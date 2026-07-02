import { execFile } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface Attendee {
  name: string;
  email: string;
  /** RSVP status: accepted | declined | tentative | pending | delegated | completed | inProcess | unknown */
  status: string;
  /** True if this attendee is the meeting organizer. */
  organizer: boolean;
}

export interface RawCalendarEvent {
  calendar: string;
  title: string;
  /** Local date-time string "YYYY-MM-DD HH:MM:SS" as read from Calendar.app */
  start: string;
  end: string;
  location: string;
  /** Raw recurrence rule string from EventKit (e.g. "FREQ=WEEKLY;BYDAY=MO"), or "" if not recurring */
  recurrence: string;
  attendees: Attendee[];
  /** Notes/description body of the event, or "" if none. */
  description: string;
}

const UNIT_SEP = "\u{1F}";
const RECORD_SEP = "\u{1E}";
const GROUP_SEP = "\u{1D}"; // separates attendees within the attendees field
const FIELD_SEP = "\u{1C}"; // separates an attendee's sub-fields (name, email, status, organizer)

function parseAttendees(field: string): Attendee[] {
  if (!field) return [];
  return field
    .split(GROUP_SEP)
    .filter((entry) => entry !== "")
    .map((entry) => {
      const [name = "", email = "", status = "", organizer = ""] = entry.split(FIELD_SEP);
      return { name, email, status: status || "unknown", organizer: organizer === "1" };
    });
}

// Resolve the compiled calendar_reader binary relative to this module file.
const distDir = join(fileURLToPath(import.meta.url), "..");
const BINARY = join(distDir, "calendar_reader");

/**
 * Fetches calendar events for [startBoundary, endBoundary) using the compiled
 * Swift/EventKit binary (dist/calendar_reader).
 *
 * EventKit uses an indexed date-range query and returns individual occurrences
 * of recurring events within the range — no manual RRULE expansion needed.
 * The recurrence field is always "" because each returned event is already a
 * concrete occurrence; TypeScript's expandEvent() treats it as a single event.
 *
 * Read-only by construction: the binary only calls
 * EKEventStore.events(matching:) with a predicate — no write methods anywhere.
 */
export async function fetchRawEvents(
  startBoundary: { y: number; m: number; d: number },
  endBoundary: { y: number; m: number; d: number },
): Promise<RawCalendarEvent[]> {
  const startArg = `${startBoundary.y}-${String(startBoundary.m).padStart(2, "0")}-${String(startBoundary.d).padStart(2, "0")}`;
  const endArg   = `${endBoundary.y}-${String(endBoundary.m).padStart(2, "0")}-${String(endBoundary.d).padStart(2, "0")}`;

  let stdout: string;
  try {
    const result = await execFileAsync(BINARY, [startArg, endArg], {
      maxBuffer: 1024 * 1024 * 32,
      timeout: 30_000,
    });
    stdout = result.stdout;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const extra = err as { stderr?: string; code?: number | string; signal?: string };
    const details = [
      extra.stderr?.trim() ? `stderr: ${extra.stderr.trim()}` : undefined,
      extra.code !== undefined ? `code: ${extra.code}` : undefined,
      extra.signal ? `signal: ${extra.signal}` : undefined,
    ]
      .filter(Boolean)
      .join(" | ");
    throw new Error(
      `calendar_reader fehlgeschlagen: ${message}` +
        (details ? ` (${details})` : "") +
        `. Sicherstellen dass 'npm run build' ausgefuehrt wurde und ` +
        `Kalender-Zugriff unter Systemeinstellungen -> Datenschutz & Sicherheit -> Kalender erteilt ist.`,
    );
  }

  const trimmed = stdout.trim();
  if (trimmed === "") return [];

  return trimmed.split(RECORD_SEP).map((rec) => {
    const fields = rec.split(UNIT_SEP);
    return {
      calendar:    fields[0] ?? "",
      title:       fields[1] ?? "",
      start:       fields[2] ?? "",
      end:         fields[3] ?? "",
      location:    fields[4] ?? "",
      recurrence:  fields[5] ?? "",
      attendees:   parseAttendees(fields[6] ?? ""),
      description: fields[7] ?? "",
    };
  });
}
