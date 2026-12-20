// Consume documented Antigravity hooks and export only local activity markers.
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { AGY_ACTIVITY_DIR, type AgyEvent } from "../src/osca/agy-activity.js";

const MAX_HOOK_BYTES = 2 * 1024 * 1024;
const metadataKeys = new Set(['"hookEventName"', '"conversationId"', '"transcriptPath"', '"fullyIdle"']);

export function hookMetadata(input: string): { id: string; event: AgyEvent } | null {
  // Tokenize the envelope. Compare only top-level metadata, without parsing prompt,
  // response, tool argument or transcript content. Ignore values in nested objects.
  const tokens = /\s+|"(?:[^"\\]|\\[\s\S])*"|[{}\[\]:,]|[^\s"{}\[\]:,]+/gy;
  const values = new Map<string, string>();
  let depth = 0;
  let previous = "";
  let key = "";
  let awaitingValue = false;
  let token: RegExpExecArray | null;
  let end = 0;
  while ((token = tokens.exec(input))) {
    const raw = token[0];
    end = tokens.lastIndex;
    if (/^\s/.test(raw)) continue;
    if (depth === 1 && awaitingValue) {
      if (metadataKeys.has(key)) {
        if (values.has(key)) return null;
        values.set(key, raw);
      }
      awaitingValue = false;
      key = "";
    } else if (depth === 1 && (previous === "{" || previous === ",") && metadataKeys.has(raw)) {
      key = raw;
    } else if (depth === 1 && raw === ":" && key) {
      awaitingValue = true;
    }
    if (raw === "{" || raw === "[") depth++;
    if (raw === "}" || raw === "]") depth--;
    previous = raw;
  }
  if (end !== input.length || depth !== 0 || input.trimStart()[0] !== "{" || previous !== "}") return null;

  const id = values.get('"conversationId"')?.match(/^"([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})"$/i)?.[1];
  const transcript = values.get('"transcriptPath"');
  // App and CLI can share global hook configuration. The App namespace and
  // conversation directory identify the source; the private filename may vary.
  const appPath = transcript?.match(/^"(?:~|\/[^"\\]+)\/\.gemini\/antigravity\/brain\/([^/"\\]+)\/([^"\\]+)"$/);
  if (!id || appPath?.[1] !== id || appPath[2].split("/").some(part => !part || part === "." || part === "..")) return null;
  switch (values.get('"hookEventName"')) {
    case '"PreInvocation"': return { id, event: "model" };
    case '"PostInvocation"': return { id, event: "between" };
    case '"Stop"': return { id, event: values.get('"fullyIdle"') === "true" ? "idle" : "between" };
    default: return null;
  }
}

async function main(): Promise<void> {
  const at = Date.now();
  const chunks: Buffer[] = [];
  let size = 0;
  // Drain oversized input without buffering or interpreting the remainder.
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size <= MAX_HOOK_BYTES) chunks.push(chunk);
  }
  if (size > MAX_HOOK_BYTES) return;
  const metadata = hookMetadata(Buffer.concat(chunks).toString("latin1"));
  if (!metadata) return;
  await writeAgyMarker(AGY_ACTIVITY_DIR, metadata, at);
}

export async function writeAgyMarker(dir: string, metadata: { id: string; event: AgyEvent }, at: number): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const stat = await lstat(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) return;
  const key = createHash("sha256").update(metadata.id).digest("hex");
  const temporary = join(dir, randomUUID() + ".tmp");
  await writeFile(temporary, JSON.stringify({ at, event: metadata.event }), { mode: 0o600, flag: "wx" });
  await rename(temporary, join(dir, key + ".json"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Fail open for the agent loop. Only the neutral hook response leaves this process.
  try { await main(); } catch {}
  process.stdout.write(process.argv[2] === "stop" ? '{"decision":"stop"}\n' : "{}\n");
}
