import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { CalendarEventResult } from "./rrule.js";
import { PROJECT_ROOT } from "./env.js";

interface AgendaConfig {
  baseUrl: string;
  model: string;
  promptFile: string;
  timeoutMs: number;
  temperature: number;
}

function resolveFromProjectRoot(p: string): string {
  return isAbsolute(p) ? p : join(PROJECT_ROOT, p);
}

function loadAgendaConfig(): AgendaConfig {
  const model = process.env.AGENDA_MODEL?.trim();
  if (!model) {
    throw new Error(
      "AGENDA_MODEL ist nicht gesetzt. Bitte in .env (Projektwurzelverzeichnis) ein installiertes, " +
        "leichtes Ollama-Modell eintragen, z. B. AGENDA_MODEL=qwen2.5-coder:3b (siehe .env.example, " +
        "installierte Modelle mit `ollama list` pruefen).",
    );
  }

  const baseUrl = (process.env.OLLAMA_BASE_URL?.trim() || "http://localhost:11434/v1").replace(/\/+$/, "");
  const promptFile = resolveFromProjectRoot(process.env.AGENDA_PROMPT_FILE?.trim() || "./agenda-prompt.txt");

  const timeoutRaw = process.env.AGENDA_TIMEOUT_SECONDS?.trim();
  const timeoutSeconds = timeoutRaw ? Number(timeoutRaw) : 120;
  if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) {
    throw new Error(`AGENDA_TIMEOUT_SECONDS muss eine positive Zahl sein (aktuell: "${timeoutRaw}").`);
  }

  const tempRaw = process.env.AGENDA_TEMPERATURE?.trim();
  const temperature = tempRaw ? Number(tempRaw) : 0.2;
  if (!Number.isFinite(temperature) || temperature < 0) {
    throw new Error(`AGENDA_TEMPERATURE muss eine nicht-negative Zahl sein (aktuell: "${tempRaw}").`);
  }

  return { baseUrl, model, promptFile, timeoutMs: timeoutSeconds * 1000, temperature };
}

async function loadPrompt(promptFile: string): Promise<string> {
  let raw: string;
  try {
    raw = await readFile(promptFile, "utf8");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Prompt-Datei "${promptFile}" konnte nicht gelesen werden: ${message}. AGENDA_PROMPT_FILE in ` +
        `.env pruefen bzw. Datei anlegen (Startpunkt: agenda-prompt.example.txt nach agenda-prompt.txt kopieren).`,
    );
  }
  const trimmed = raw.trim();
  if (trimmed === "") {
    throw new Error(`Prompt-Datei "${promptFile}" ist leer. Ein Formatierungs-Prompt ist erforderlich.`);
  }
  return trimmed;
}

// Only the fields the prompt actually describes as input - keeps the payload small and
// avoids leaking calendar/location/recurrence into the model context unnecessarily.
function toAgendaPayload(events: CalendarEventResult[]) {
  return events.map(({ title, start, end, attendees, description }) => ({
    title,
    start,
    end,
    attendees: attendees ?? [],
    description: description ?? "",
  }));
}

export async function generateDailyAgenda(events: CalendarEventResult[]): Promise<string> {
  const config = loadAgendaConfig();
  const prompt = await loadPrompt(config.promptFile);
  const payload = toAgendaPayload(events);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);

  let response: Response;
  try {
    response = await fetch(`${config.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: config.model,
        stream: false,
        temperature: config.temperature,
        messages: [
          { role: "system", content: prompt },
          { role: "user", content: JSON.stringify(payload) },
        ],
      }),
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error(
        `Ollama-Anfrage nach ${config.timeoutMs / 1000}s abgebrochen (Timeout). Ggf. ` +
          `AGENDA_TIMEOUT_SECONDS in .env erhoehen oder Modell "${config.model}" vorab per ` +
          `\`ollama run ${config.model}\` laden (Cold Start).`,
      );
    }
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Ollama unter "${config.baseUrl}" nicht erreichbar: ${message}. Laeuft Ollama ` +
        `(\`ollama serve\`)? OLLAMA_BASE_URL in .env pruefen.`,
    );
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    const bodyText = await response.text().catch(() => "");
    if (response.status === 404 || /model .*not found/i.test(bodyText)) {
      throw new Error(
        `Ollama-Modell "${config.model}" nicht gefunden/nicht geladen (HTTP ${response.status}). ` +
          `Mit \`ollama list\` pruefen bzw. \`ollama pull ${config.model}\` ausfuehren. Antwort: ${bodyText}`,
      );
    }
    throw new Error(`Ollama-Anfrage fehlgeschlagen (HTTP ${response.status}): ${bodyText}`);
  }

  const json = (await response.json()) as { choices?: { message?: { content?: string } }[] };
  const text = json.choices?.[0]?.message?.content;
  if (!text || text.trim() === "") {
    throw new Error(`Ollama-Antwort enthielt keinen Text (Modell "${config.model}").`);
  }
  return text;
}
