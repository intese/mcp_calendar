import EventKit
import Foundation

// Unit Separator / Record Separator — same as the TypeScript side expects.
// Group Separator packs the attendee list into one field; File Separator packs
// the sub-fields (name, email, status, organizer) of a single attendee.
let US = "\u{1F}"
let RS = "\u{1E}"
let GS = "\u{1D}"
let FS = "\u{1C}"

/// Replaces the control characters used as delimiters (and newlines) with spaces
/// so free-text fields like notes/title/location cannot corrupt the record framing.
func sanitize(_ s: String) -> String {
    var out = s
    for ch in ["\u{1C}", "\u{1D}", "\u{1E}", "\u{1F}", "\n", "\r"] {
        out = out.replacingOccurrences(of: ch, with: " ")
    }
    return out
}

/// Maps EKParticipantStatus to a stable lowercase string for the JSON output.
func statusString(_ status: EKParticipantStatus) -> String {
    switch status {
    case .accepted:  return "accepted"
    case .declined:  return "declined"
    case .tentative: return "tentative"
    case .pending:   return "pending"
    case .delegated: return "delegated"
    case .completed: return "completed"
    case .inProcess: return "inProcess"
    default:         return "unknown"
    }
}

/// Extracts a bare email address from an EKParticipant's mailto: URL.
func email(from participant: EKParticipant) -> String {
    let raw = participant.url.absoluteString
    return raw.hasPrefix("mailto:") ? String(raw.dropFirst("mailto:".count)) : raw
}

let store = EKEventStore()
let sema = DispatchSemaphore(value: 0)
var accessGranted = false

if #available(macOS 14.0, *) {
    store.requestFullAccessToEvents { granted, _ in
        accessGranted = granted
        sema.signal()
    }
} else {
    store.requestAccess(to: .event) { granted, _ in
        accessGranted = granted
        sema.signal()
    }
}
sema.wait()

guard accessGranted else {
    fputs("Fehler: Kein Kalender-Zugriff. Systemeinstellungen -> Datenschutz & Sicherheit -> Kalender.\n", stderr)
    exit(1)
}

guard CommandLine.arguments.count >= 3 else {
    fputs("Verwendung: calendar_reader YYYY-MM-DD YYYY-MM-DD\n", stderr)
    exit(1)
}

let dayFmt = DateFormatter()
dayFmt.dateFormat = "yyyy-MM-dd"
dayFmt.timeZone = TimeZone.current

guard let startDate = dayFmt.date(from: CommandLine.arguments[1]),
      let endDate   = dayFmt.date(from: CommandLine.arguments[2]) else {
    fputs("Fehler: Ungültiges Datum — Format YYYY-MM-DD erwartet.\n", stderr)
    exit(1)
}

let isoFmt = DateFormatter()
isoFmt.dateFormat = "yyyy-MM-dd HH:mm:ss"
isoFmt.timeZone = TimeZone.current

// EventKit expands recurring events within the range — each returned event
// is already a concrete occurrence, so we output recurrence as empty and let
// the TypeScript side treat it as a single non-recurring occurrence.
let predicate = store.predicateForEvents(withStart: startDate, end: endDate, calendars: nil)
let events = store.events(matching: predicate)

var records: [String] = []
for event in events {
    let title    = sanitize(event.title ?? "")
    let start    = isoFmt.string(from: event.startDate)
    let end      = isoFmt.string(from: event.endDate)
    let calendar = sanitize(event.calendar.title)
    let location = sanitize(event.location ?? "")
    let notes    = sanitize(event.notes ?? "")

    let organizerURL = event.organizer?.url
    let attendees = (event.attendees ?? []).map { p -> String in
        let name      = sanitize(p.name ?? "")
        let mail      = sanitize(email(from: p))
        let status    = statusString(p.participantStatus)
        let organizer = (organizerURL != nil && p.url == organizerURL) ? "1" : ""
        return [name, mail, status, organizer].joined(separator: FS)
    }.joined(separator: GS)

    records.append([calendar, title, start, end, location, "", attendees, notes].joined(separator: US))
}

print(records.joined(separator: RS), terminator: "")
