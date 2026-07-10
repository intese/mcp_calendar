# MCP Calendar Reader

A **read-only** [Model Context Protocol](https://modelcontextprotocol.io) (MCP) server that
exposes your macOS **Calendar.app** events to Claude and other MCP clients.

It registers two tools:

- `get_calendar_events(start_date, end_date, include_details?)` — returns the events in a date
  range. By default the response is compact; pass `include_details: true` to also get
  attendees and notes.
- `get_daily_agenda(date, end_date?)` — same underlying data, but filtered and formatted into
  ready-to-use Markdown by a local Ollama model, using a prompt you control. See
  [Tool: `get_daily_agenda`](#tool-get_daily_agenda) below.

The server is read-only by construction: it only ever *queries* EventKit and never creates,
edits, or deletes events. `get_daily_agenda` additionally makes an outbound HTTP call to a
**local** Ollama instance — no other network access.

## Features

- 📅 Reads events from all local macOS calendars for any date range
- 👥 Optionally returns **attendees** with name, email, RSVP status, and organizer flag (`include_details: true`)
- 📝 Optionally returns the event **description** (notes body) (`include_details: true`)
- 🔁 Recurring events are expanded to concrete occurrences within the range
- 🧹 `get_daily_agenda` offloads filtering/formatting to a local, lightweight Ollama model —
  no large-agent reasoning turn needed just to reformat a calendar
- 🔒 **Read-only** towards Calendar.app — no write access to your calendar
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

### Set up `get_daily_agenda` (optional)

`get_daily_agenda` needs a local [Ollama](https://ollama.com) instance and its own config:

```bash
cp .env.example .env
cp agenda-prompt.example.txt agenda-prompt.txt
```

Then edit `.env` and set `AGENDA_MODEL` to a model you have pulled (`ollama list`), e.g.:

```bash
ollama pull qwen2.5-coder:3b
```

Both `.env` and `agenda-prompt.txt` are gitignored — they're your local, machine-specific
config and prompt customizations. `.env.example` / `agenda-prompt.example.txt` are the
tracked starting points; copy-then-edit, don't edit the `.example` files directly.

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

### `.env` variables (for `get_daily_agenda`)

| Variable                 | Required | Default                         | Meaning |
|---------------------------|----------|----------------------------------|---------|
| `OLLAMA_BASE_URL`         | no       | `http://localhost:11434/v1`      | OpenAI-compatible Ollama endpoint |
| `AGENDA_MODEL`            | **yes**  | — (error if unset)               | Ollama model tag used for filtering/formatting, e.g. `qwen2.5-coder:3b` — intentionally a **lightweight** model, that's the whole point of this tool |
| `AGENDA_PROMPT_FILE`      | no       | `./agenda-prompt.txt`            | Path to the system prompt file (relative to the project root, or absolute) |
| `AGENDA_TIMEOUT_SECONDS`  | no       | `120`                            | Timeout for the Ollama call (cold starts can be slow) |
| `AGENDA_TEMPERATURE`      | no       | `0.2`                            | Sampling temperature — kept low, this is a deterministic formatting task |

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

### Tool: `get_daily_agenda`

| Parameter  | Type   | Description                                                        |
|------------|--------|----------------------------------------------------------------------|
| `date`     | string | Required. Day to fetch, `YYYY-MM-DD`                                |
| `end_date` | string | Optional, `YYYY-MM-DD`. If set, queries the range `date`–`end_date` (inclusive) instead of a single day. |

Internally this always fetches full details (attendees + description) — the same data
`get_calendar_events` returns with `include_details: true` — then sends it, together with the
prompt in `agenda-prompt.txt`, to a local Ollama chat-completions endpoint (`stream: false`,
low temperature). The model's response is returned **verbatim** as Markdown; the server does
no further parsing or post-processing. The default prompt filters out a known bogus recurring
event (matched by a configurable title substring), merges exact duplicate events (an Apple
Calendar bug can double-book the same meeting), and strips Teams-meeting boilerplate out of
descriptions — see `agenda-prompt.example.txt` for the exact rules, and edit
`agenda-prompt.txt` to change them (e.g. to plug in your own recurring bogus event's title).

Errors (Ollama unreachable, model not found/not pulled, request timeout, missing/empty prompt
file) are returned as a normal tool error (`isError: true`) with a message pointing at the
relevant `.env` variable — never a crash.

**Known limitation — small models don't reliably apply substring filters.** In testing,
`qwen2.5-coder:3b` merges duplicates and strips boilerplate correctly, but does *not*
reliably drop events matching a configured title-substring filter rule — this held up even
after rewriting the prompt (step-by-step phrasing, restating the rule at the end, English
instead of German instructions) and after trying alternative ~2–4B models (`llama3.2:3b-instruct`,
`qwen2.5:3b-instruct`, `gemma2:2b` — all performed worse overall, not just on the filter).
An isolated test with *only* the filter rule and no other instructions still failed, which
suggests this specific substring-exclusion task is near/above what small local models can
reliably do, rather than a fixable prompt issue. Larger local models (7B+) are more capable
but were too slow on typical consumer hardware (>120s, hitting `AGENDA_TIMEOUT_SECONDS`).
If 100% reliable filtering of a known, fixed substring matters more than keeping *all*
logic prompt-configurable, filtering that one rule in code before the Ollama call (instead of
via the prompt) would be the robust fix — not implemented here, since it trades off the
"everything lives in the editable prompt" design goal.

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
   result; `src/index.ts` registers the MCP tools and returns the response.

`get_daily_agenda` reuses the same fetch/expand pipeline, then hands the result to
`src/ollama_client.ts`, which loads config from `.env` (via `src/env.ts`) and the prompt from
`agenda-prompt.txt`, and makes a single `fetch` call to Ollama's OpenAI-compatible
chat-completions endpoint.

| File | Purpose |
|------|---------|
| `src/index.ts`              | MCP server setup, `get_calendar_events` / `get_daily_agenda` tool handlers |
| `src/applescript.ts`        | Runs the Swift binary and parses its output into raw events |
| `src/rrule.ts`               | RRULE parsing / occurrence expansion, output shaping |
| `src/calendar_reader.swift` | EventKit query + serialization |
| `src/env.ts`                | Loads `.env` from the project root (resolved via `import.meta.url`, not `cwd()`) |
| `src/ollama_client.ts`      | Builds the Ollama request, handles timeout/error cases, returns the model's Markdown |

## License

Licensed under the [Apache License 2.0](LICENSE).
