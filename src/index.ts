#!/usr/bin/env node
import "./env.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { fetchRawEvents } from "./applescript.js";
import { expandEvent, type CalendarEventResult } from "./rrule.js";
import { generateDailyAgenda } from "./ollama_client.js";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseDateOnly(s: string): { y: number; m: number; d: number } {
  const [y, m, d] = s.split("-").map(Number) as [number, number, number];
  const check = new Date(y, m - 1, d);
  if (check.getFullYear() !== y || check.getMonth() !== m - 1 || check.getDate() !== d) {
    throw new Error(`Ungueltiges Datum: "${s}"`);
  }
  return { y, m, d };
}

function resolveDateRange(startDateStr: string, endDateStr?: string): { rangeStart: Date; rangeEnd: Date } {
  const start = parseDateOnly(startDateStr);
  const endInclusive = endDateStr ? parseDateOnly(endDateStr) : start;

  const rangeStart = new Date(start.y, start.m - 1, start.d, 0, 0, 0);
  // end_date is inclusive, so the exclusive upper bound is the day after it.
  const rangeEnd = new Date(endInclusive.y, endInclusive.m - 1, endInclusive.d + 1, 0, 0, 0);

  if (rangeEnd <= rangeStart) {
    throw new Error("end_date muss auf oder nach start_date/date liegen.");
  }
  return { rangeStart, rangeEnd };
}

async function fetchExpandedEvents(rangeStart: Date, rangeEnd: Date): Promise<CalendarEventResult[]> {
  const rawEvents = await fetchRawEvents(
    { y: rangeStart.getFullYear(), m: rangeStart.getMonth() + 1, d: rangeStart.getDate() },
    { y: rangeEnd.getFullYear(),   m: rangeEnd.getMonth() + 1,   d: rangeEnd.getDate() },
  );

  const events: CalendarEventResult[] = [];
  for (const raw of rawEvents) {
    events.push(...expandEvent(raw, rangeStart, rangeEnd));
  }
  events.sort((a, b) => a.start.localeCompare(b.start));
  return events;
}

const server = new McpServer({
  name: "calendar-reader",
  version: "1.0.0",
});

server.registerTool(
  "get_calendar_events",
  {
    title: "Get Calendar Events",
    description:
      "Liest Termine aus der macOS Calendar-App (Calendar.app) fuer einen Zeitraum - rein lesend, " +
      "es gibt keine Funktion zum Anlegen, Aendern oder Loeschen von Terminen. " +
      "Beruecksichtigt wiederkehrende Termine (FREQ=DAILY/WEEKLY/MONTHLY/YEARLY mit INTERVAL/BYDAY/UNTIL/COUNT). " +
      "Liefert pro Termin standardmaessig kompakt: title, start, end, calendar, optional location. " +
      "Mit include_details=true zusaetzlich attendees (Teilnehmer mit name, email, status, organizer) " +
      "und description (Notizen/Inhalt) - das kann pro Termin sehr lang werden.",
    inputSchema: {
      start_date: z.string().regex(DATE_RE, "Format YYYY-MM-DD").describe("Startdatum (inklusive), Format YYYY-MM-DD"),
      end_date: z.string().regex(DATE_RE, "Format YYYY-MM-DD").describe("Enddatum (inklusive), Format YYYY-MM-DD"),
      include_details: z
        .boolean()
        .optional()
        .describe(
          "Wenn true: attendees und description mit ausgeben. Default false - haelt die Antwort kompakt, " +
          "besonders wichtig bei mehreren Terminen mit vielen Teilnehmern.",
        ),
    },
  },
  async ({ start_date, end_date, include_details }) => {
    try {
      const { rangeStart, rangeEnd } = resolveDateRange(start_date, end_date);
      const events = await fetchExpandedEvents(rangeStart, rangeEnd);

      const output = include_details
        ? events
        : events.map(({ attendees, description, ...compact }) => compact);

      // Nothing is persisted to disk - this JSON is only ever returned as the tool response.
      return {
        content: [{ type: "text" as const, text: JSON.stringify({ events: output }, null, 2) }],
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        content: [{ type: "text" as const, text: `Fehler beim Lesen des Kalenders: ${message}` }],
        isError: true,
      };
    }
  },
);

server.registerTool(
  "get_daily_agenda",
  {
    title: "Get Daily Agenda",
    description:
      "Liest Termine fuer einen Tag (oder optional einen Zeitraum) mit vollen Details (Attendees + " +
      "Beschreibung) und laesst sie von einem lokalen Ollama-Modell filtern/formatieren " +
      "(z. B. irrelevante Termine raus, Duplikate zusammengefuehrt, Boilerplate aus der Beschreibung " +
      "entfernt) - Filter-/Format-Logik ist im Prompt konfigurierbar (siehe agenda-prompt.txt / " +
      "AGENDA_PROMPT_FILE). Gibt fertiges Markdown zurueck, unveraendert vom Modell. Erfordert einen " +
      "laufenden lokalen Ollama-Server und AGENDA_MODEL in .env.",
    inputSchema: {
      date: z.string().regex(DATE_RE, "Format YYYY-MM-DD").describe("Datum des Tages, Format YYYY-MM-DD"),
      end_date: z
        .string()
        .regex(DATE_RE, "Format YYYY-MM-DD")
        .optional()
        .describe("Optional: Enddatum (inklusive) fuer einen Zeitraum ab 'date', Format YYYY-MM-DD"),
    },
  },
  async ({ date, end_date }) => {
    try {
      const { rangeStart, rangeEnd } = resolveDateRange(date, end_date);
      const events = await fetchExpandedEvents(rangeStart, rangeEnd);
      const markdown = await generateDailyAgenda(events);
      return { content: [{ type: "text" as const, text: markdown }] };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        content: [{ type: "text" as const, text: `Fehler beim Erzeugen der Tagesagenda: ${message}` }],
        isError: true,
      };
    }
  },
);

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err: unknown) => {
  process.stderr.write(`Fatal error starting calendar-reader MCP server: ${String(err)}\n`);
  process.exit(1);
});
