import type { Attendee, RawCalendarEvent } from "./applescript.js";

export interface CalendarEventResult {
  title: string;
  /** ISO-ish local date-time, e.g. "2026-06-30T09:00:00" */
  start: string;
  end: string;
  calendar: string;
  location?: string;
  attendees?: Attendee[];
  description?: string;
}

type Freq = "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";

interface ParsedRule {
  freq: Freq;
  interval: number;
  byDay: string[]; // e.g. ["MO", "WE"], ordinal prefixes (e.g. "2MO") are not supported and stripped
  until?: Date;
  count?: number;
}

/** Sunday=0 ... Saturday=6, matching both RRULE's two-letter codes and JS Date#getDay(). */
const WEEKDAY_CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

function mondayOffset(jsDay: number): number {
  // Days since the most recent Monday (Monday itself = 0).
  return (jsDay + 6) % 7;
}

function parseLocalDateTime(s: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(s);
  if (!m) return null;
  const [, y, mo, d, h, mi, se] = m as unknown as [string, string, string, string, string, string, string];
  return new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(se));
}

function parseUntil(raw: string): Date | undefined {
  // EventKit/Calendar.app renders UNTIL as UTC: "YYYYMMDDTHHMMSSZ" (rarely date-only "YYYYMMDD").
  const utc = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(raw);
  if (utc) {
    const [, y, mo, d, h, mi, se] = utc as unknown as [string, string, string, string, string, string, string];
    return new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(se)));
  }
  const dateOnly = /^(\d{4})(\d{2})(\d{2})$/.exec(raw);
  if (dateOnly) {
    const [, y, mo, d] = dateOnly as unknown as [string, string, string, string];
    return new Date(Number(y), Number(mo) - 1, Number(d), 23, 59, 59);
  }
  return undefined;
}

/**
 * Parses an EventKit-style recurrence string (e.g.
 * "FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20261231T220000Z") into its parts.
 * Returns null for empty/unrecognized FREQ values so callers can fall back
 * to treating the event as a single, non-recurring occurrence.
 */
function parseRecurrence(rule: string): ParsedRule | null {
  if (!rule) return null;

  const parts: Record<string, string> = {};
  for (const segment of rule.split(";")) {
    const eq = segment.indexOf("=");
    if (eq === -1) continue;
    parts[segment.slice(0, eq).toUpperCase()] = segment.slice(eq + 1);
  }

  const freq = parts.FREQ;
  if (freq !== "DAILY" && freq !== "WEEKLY" && freq !== "MONTHLY" && freq !== "YEARLY") {
    return null;
  }

  const interval = parts.INTERVAL ? Math.max(1, parseInt(parts.INTERVAL, 10) || 1) : 1;
  const byDay = parts.BYDAY
    ? parts.BYDAY.split(",")
        .map((d) => d.replace(/^[+-]?\d*/, "").toUpperCase())
        .filter((d) => WEEKDAY_CODES.includes(d))
    : [];

  return {
    freq,
    interval,
    byDay,
    until: parts.UNTIL ? parseUntil(parts.UNTIL) : undefined,
    count: parts.COUNT ? parseInt(parts.COUNT, 10) : undefined,
  };
}

function isoLocal(d: Date): string {
  const pad = (n: number) => n.toString().padStart(2, "0");
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  );
}

function overlaps(evtStart: Date, evtEnd: Date, rangeStart: Date, rangeEnd: Date): boolean {
  return evtStart < rangeEnd && evtEnd > rangeStart;
}

function addDays(d: Date, n: number): Date {
  const r = new Date(d);
  r.setDate(r.getDate() + n);
  return r;
}

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/** Shared expansion loop for FREQ values without weekday lists (DAILY/MONTHLY/YEARLY). */
function expandSimple(
  freq: "DAILY" | "MONTHLY" | "YEARLY",
  masterStart: Date,
  durationMs: number,
  rule: ParsedRule,
  seriesEnd: Date,
  rangeStart: Date,
  rangeEnd: Date,
): Array<{ start: Date; end: Date }> {
  const out: Array<{ start: Date; end: Date }> = [];
  let cursor = new Date(masterStart);
  let occurrenceIndex = 0;

  // Fast-forward cursor to near rangeStart to avoid iterating through years of past occurrences.
  // Only safe when count is unlimited — COUNT-based series must track every occurrence index precisely.
  if (rule.count === undefined && cursor < rangeStart) {
    const effectiveStart = new Date(rangeStart.getTime() - durationMs);
    if (freq === "DAILY") {
      const msPerStep = rule.interval * 86_400_000;
      const skip = Math.max(0, Math.floor((effectiveStart.getTime() - cursor.getTime()) / msPerStep) - 1);
      cursor.setDate(cursor.getDate() + skip * rule.interval);
    } else if (freq === "MONTHLY") {
      const monthDiff =
        (effectiveStart.getFullYear() - cursor.getFullYear()) * 12 +
        (effectiveStart.getMonth() - cursor.getMonth());
      const skip = Math.max(0, Math.floor(monthDiff / rule.interval) - 1);
      cursor.setMonth(cursor.getMonth() + skip * rule.interval);
    } else {
      const skip = Math.max(
        0,
        Math.floor((effectiveStart.getFullYear() - cursor.getFullYear()) / rule.interval) - 1,
      );
      cursor.setFullYear(cursor.getFullYear() + skip * rule.interval);
    }
  }

  while (cursor < seriesEnd) {
    if (rule.count !== undefined && occurrenceIndex >= rule.count) break;

    const occEnd = new Date(cursor.getTime() + durationMs);
    if (overlaps(cursor, occEnd, rangeStart, rangeEnd)) {
      out.push({ start: cursor, end: occEnd });
    }
    occurrenceIndex++;

    const next = new Date(cursor);
    if (freq === "DAILY") next.setDate(next.getDate() + rule.interval);
    else if (freq === "MONTHLY") next.setMonth(next.getMonth() + rule.interval);
    else next.setFullYear(next.getFullYear() + rule.interval);
    cursor = next;
  }

  return out;
}

/** Expansion for FREQ=WEEKLY, honoring BYDAY (plain weekday list, no ordinal prefixes). */
function expandWeekly(
  masterStart: Date,
  durationMs: number,
  rule: ParsedRule,
  seriesEnd: Date,
  rangeStart: Date,
  rangeEnd: Date,
): Array<{ start: Date; end: Date }> {
  const out: Array<{ start: Date; end: Date }> = [];
  const days = rule.byDay.length > 0 ? rule.byDay : [WEEKDAY_CODES[masterStart.getDay()] as string];
  let weekStart = addDays(startOfDay(masterStart), -mondayOffset(masterStart.getDay()));
  let occurrenceIndex = 0;

  // Fast-forward weekStart to near rangeStart to avoid iterating through years of past weeks.
  // Only safe when count is unlimited.
  if (rule.count === undefined && weekStart < rangeStart) {
    const effectiveStart = new Date(rangeStart.getTime() - durationMs);
    const daysDiff = Math.max(0, (effectiveStart.getTime() - weekStart.getTime()) / 86_400_000);
    const skip = Math.max(0, Math.floor(daysDiff / (7 * rule.interval)) - 1);
    weekStart = addDays(weekStart, skip * 7 * rule.interval);
  }

  weekLoop: while (weekStart < seriesEnd) {
    const candidates: Date[] = [];
    for (const code of days) {
      const idx = WEEKDAY_CODES.indexOf(code);
      if (idx < 0) continue;
      const dayDate = addDays(weekStart, mondayOffset(idx));
      const occStart = new Date(
        dayDate.getFullYear(),
        dayDate.getMonth(),
        dayDate.getDate(),
        masterStart.getHours(),
        masterStart.getMinutes(),
        masterStart.getSeconds(),
      );
      if (occStart >= masterStart) candidates.push(occStart);
    }
    candidates.sort((a, b) => a.getTime() - b.getTime());

    for (const occStart of candidates) {
      if (occStart >= seriesEnd) continue;
      if (rule.count !== undefined && occurrenceIndex >= rule.count) break weekLoop;

      const occEnd = new Date(occStart.getTime() + durationMs);
      if (overlaps(occStart, occEnd, rangeStart, rangeEnd)) {
        out.push({ start: occStart, end: occEnd });
      }
      occurrenceIndex++;
    }

    weekStart = addDays(weekStart, 7 * rule.interval);
  }

  return out;
}

/**
 * Expands a single (possibly recurring) raw event into zero or more
 * occurrences overlapping [rangeStart, rangeEnd).
 *
 * Covers the common recurrence shapes: FREQ=DAILY/WEEKLY/MONTHLY/YEARLY with
 * INTERVAL, BYDAY (plain weekday list), UNTIL and COUNT. Unrecognized or
 * unsupported rules (e.g. ordinal BYDAY like "2MO", BYMONTHDAY, BYSETPOS)
 * fall back to returning only the master occurrence - under-reporting an
 * edge case is preferable to silently inventing dates.
 */
export function expandEvent(raw: RawCalendarEvent, rangeStart: Date, rangeEnd: Date): CalendarEventResult[] {
  const masterStart = parseLocalDateTime(raw.start);
  const masterEnd = parseLocalDateTime(raw.end);
  if (!masterStart || !masterEnd) return [];

  const toResult = (s: Date, e: Date): CalendarEventResult => ({
    title: raw.title,
    start: isoLocal(s),
    end: isoLocal(e),
    calendar: raw.calendar,
    ...(raw.location ? { location: raw.location } : {}),
    ...(raw.attendees.length ? { attendees: raw.attendees } : {}),
    ...(raw.description ? { description: raw.description } : {}),
  });

  const rule = raw.recurrence ? parseRecurrence(raw.recurrence) : null;

  if (!rule) {
    return overlaps(masterStart, masterEnd, rangeStart, rangeEnd) ? [toResult(masterStart, masterEnd)] : [];
  }

  const durationMs = masterEnd.getTime() - masterStart.getTime();
  const seriesEnd = rule.until && rule.until < rangeEnd ? rule.until : rangeEnd;

  const occurrences =
    rule.freq === "WEEKLY"
      ? expandWeekly(masterStart, durationMs, rule, seriesEnd, rangeStart, rangeEnd)
      : expandSimple(rule.freq, masterStart, durationMs, rule, seriesEnd, rangeStart, rangeEnd);

  return occurrences.map((occ) => toResult(occ.start, occ.end));
}
