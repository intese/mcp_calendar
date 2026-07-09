# MCP Calendar Reader

A **read-only** [Model Context Protocol](https://modelcontextprotocol.io) (MCP) server that
exposes your macOS **Calendar.app** events to Claude and other MCP clients.

It registers a single tool, `get_calendar_events(start_date, end_date, include_details?)`,
that returns the events in a date range. By default the response is compact; pass
`include_details: true` to also get attendees and notes. The server is read-only by
construction: it only ever *queries* EventKit and never creates, edits, or deletes events.

## Features

- 📅 Reads events from all local macOS calendars for any date range
- 👥 Optionally returns **attendees** with name, email, RSVP status, and organizer flag (`include_details: true`)
- 📝 Optionally returns the event **description** (notes body) (`include_details: true`)
- 🔁 Recurring events are expanded to concrete occurrences within the range
- 🔒 **Read-only** — no write access to your calendar
- 🕔 Local time, no timezone conversion — dates are returned exactly as Calendar.app reports them

## Requirements

- **macOS 14 (Sonoma) or later** — the server uses EventKit's full-access API
- **Node.js 18+**
- **Xcode Command Line Tools** (provides the `swiftc` compiler) — install with:
  ```bash
  xcode-select --install
  ```

## Installation

```bash
git clone <your-repo-url> MCP_Calendar
cd MCP_Calendar
npm install
npm run build
```

`npm run build` does two things:

1. Compiles the TypeScript in `src/` to `dist/` (`tsc`)
2. Compiles the Swift/EventKit helper binary to `dist/calendar_reader` (`swiftc`)

### Grant calendar access

The first time the server runs, macOS prompts for Calendar access. Approve it, or grant it
manually under:

> **System Settings → Privacy & Security → Calendars → (your MCP client)**

If access is denied, the tool returns an error explaining how to enable it.

## Configuration

### Claude Desktop

Add the server to `~/Library/Application Support/Claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "calendar-reader": {
      "command": "node",
      "args": ["/absolute/path/to/MCP_Calendar/dist/index.js"]
    }
  }
}
```

Restart Claude Desktop afterwards. (Whenever you rebuild the server, reload it so the running
process picks up the new code.)

### Claude Code

```bash
claude mcp add calendar-reader -- node /absolute/path/to/MCP_Calendar/dist/index.js
```

## Usage

Once configured, ask your MCP client for calendar events in natural language, e.g.:

> *"Show me my calendar events for today."*

The client calls the `get_calendar_events` tool under the hood.

### Tool: `get_calendar_events`

| Parameter         | Type    | Description                                                        |
|-------------------|---------|----------------------------------------------------------------------|
| `start_date`      | string  | Start date (inclusive), `YYYY-MM-DD`                                |
| `end_date`        | string  | End date (inclusive), `YYYY-MM-DD`                                  |
| `include_details` | boolean | Optional, default `false`. When `true`, includes `attendees` and `description`. Keep it `false` for compact responses (e.g. multiple events, or smaller/local models that struggle with long tool outputs). |

**Example response** (with `include_details: true`):

```json
{
  "events": [
    {
      "title": "Project Status ERP2030",
      "start": "2026-07-02T09:00:00",
      "end": "2026-07-02T10:00:00",
      "calendar": "Work",
      "location": "Microsoft Teams Meeting",
      "attendees": [
        { "name": "Alice Example", "email": "alice@example.com", "status": "accepted",  "organizer": true  },
        { "name": "Bob Example",   "email": "bob@example.com",   "status": "declined",  "organizer": false }
      ],
      "description": "Bi-weekly status sync for the ERP2030 project…"
    }
  ]
}
```

**Notes on the fields:**

- Dates use ISO-local format (`YYYY-MM-DDThh:mm:ss`) with **no timezone conversion**.
- Without `include_details: true`, only `title, start, end, calendar` and optional
  `location` are returned — `attendees` and `description` are omitted entirely.
- `location` is omitted when the event has no such data; `attendees` and `description` are
  omitted both when absent on the event **and** whenever `include_details` is not `true`.
- `status` is one of `accepted`, `declined`, `tentative`, `pending`, `delegated`,
  `completed`, `inProcess`, or `unknown`.
- `organizer` is `true` for the meeting organizer.

## Development

```bash
npm run dev     # tsc --watch (TypeScript only; re-run `npm run build` to recompile the Swift binary)
npm run build   # full build: TypeScript + Swift binary
npm start       # run the server over stdio
```

### Architecture

The server reads events in two stages:

1. **`src/calendar_reader.swift`** — a compiled Swift/EventKit binary queries the event store
   with a date-range predicate and serializes each event (including attendees and notes) to
   stdout using control-character delimiters. EventKit already expands recurring events into
   concrete occurrences within the range.
2. **TypeScript (`src/`)** — `src/applescript.ts` spawns the binary and parses its output into
   raw events; `src/rrule.ts` provides a recurrence-expansion fallback and shapes the final
   result; `src/index.ts` registers the MCP tool and returns the JSON response.

| File | Purpose |
|------|---------|
| `src/index.ts`            | MCP server setup, `get_calendar_events` tool handler |
| `src/applescript.ts`      | Runs the Swift binary and parses its output into raw events |
| `src/rrule.ts`            | RRULE parsing / occurrence expansion, output shaping |
| `src/calendar_reader.swift` | EventKit query + serialization |

## License

Licensed under the [Apache License 2.0](LICENSE).
