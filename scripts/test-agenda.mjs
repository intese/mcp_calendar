#!/usr/bin/env node
// Manueller Test-Client fuer get_daily_agenda / get_calendar_events. Nicht Teil des Servers,
// nur ein Dev-Helper. Aufruf:
//   node scripts/test-agenda.mjs get_daily_agenda 2026-07-13
//   node scripts/test-agenda.mjs get_calendar_events 2026-07-13 2026-07-13 true
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const projectRoot = join(fileURLToPath(import.meta.url), "..", "..");
const [, , tool = "get_daily_agenda", ...rest] = process.argv;

const argsByTool = {
  get_daily_agenda: () => ({ date: rest[0] ?? "2026-07-13", ...(rest[1] ? { end_date: rest[1] } : {}) }),
  get_calendar_events: () => ({
    start_date: rest[0] ?? "2026-07-13",
    end_date: rest[1] ?? rest[0] ?? "2026-07-13",
    include_details: rest[2] === "true",
  }),
};

const transport = new StdioClientTransport({
  command: "node",
  args: [join(projectRoot, "dist", "index.js")],
});

const client = new Client({ name: "test-client", version: "1.0.0" });
await client.connect(transport);

const args = (argsByTool[tool] ?? argsByTool.get_daily_agenda)();
const start = Date.now();
const result = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 180_000 });
const elapsed = ((Date.now() - start) / 1000).toFixed(1);

console.log(`--- ${tool}(${JSON.stringify(args)}) - ${elapsed}s ---`);
console.log(result.content[0].text);
if (result.isError) console.log("(isError: true)");

await client.close();
process.exit(0);
