import { config as loadDotenv } from "dotenv";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Project root = one level up from dist/ (this file compiles to dist/env.js). Resolved via
// import.meta.url, not process.cwd() - MCP clients (Claude Desktop, Claude Code) can launch
// this process with an arbitrary working directory.
export const PROJECT_ROOT = join(fileURLToPath(import.meta.url), "..", "..");

// .env is optional (config can also be injected via the MCP client's "env" field), so a
// missing file is not an error - dotenv just silently no-ops here.
loadDotenv({ path: join(PROJECT_ROOT, ".env") });
