import { constants } from "node:fs";
import { lstat, open, opendir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export type AgyState = "CLOSED" | "OPEN" | "WORKING" | "IDLE" | "UNKNOWN";
export type AgyEvent = "model" | "between" | "idle";
export interface AgyMarker { at: number; event: AgyEvent }

export const AGY_ACTIVITY_DIR = join(homedir(), ".local/state/osca/agy-activity");
const MODEL_WINDOW_MS = 60_000;
const IDLE_WINDOW_MS = 300_000;

export function agyState(launchedAt: number | undefined, markers: AgyMarker[] | null, now: number): AgyState {
  if (launchedAt === undefined || launchedAt > now) return "UNKNOWN";
  if (launchedAt === 0) return "CLOSED";
  if (!markers) return "UNKNOWN";
  const current = markers.filter(marker => marker.at >= launchedAt);
  if (current.some(marker => marker.at > now)) return "UNKNOWN";
  if (current.some(marker => marker.event === "model" && now - marker.at < MODEL_WINDOW_MS)) return "WORKING";
  if (current.some(marker => marker.event !== "idle")) return "UNKNOWN";
  return current.some(marker => now - marker.at < IDLE_WINDOW_MS) ? "IDLE" : "OPEN";
}

export async function readAgyMarkers(dir: string, launchedAt: number): Promise<AgyMarker[] | null> {
  let stat;
  try {
    stat = await lstat(dir);
  } catch (error) {
    // An unconfigured sensor leaves verified app presence available.
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? [] : null;
  }
  try {
    if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) return null;
    const entries = await opendir(dir);
    const markers: AgyMarker[] = [];
    let scanned = 0;
    for await (const entry of entries) {
      if (++scanned > 4096) return null;
      if (!/^[a-f0-9]{64}\.json$/.test(entry.name)) continue;
      const file = await open(join(dir, entry.name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const info = await file.stat();
        if (!info.isFile() || info.uid !== stat.uid || (info.mode & 0o077) !== 0 || info.size > 96) return null;
        if (info.mtimeMs < launchedAt) continue;
        const buffer = Buffer.alloc(97);
        const { bytesRead } = await file.read(buffer);
        if (bytesRead > 96) return null;
        const marker = JSON.parse(buffer.toString("utf8", 0, bytesRead));
        if (!Number.isSafeInteger(marker?.at) || marker.at <= 0 ||
            !["model", "between", "idle"].includes(marker?.event)) return null;
        markers.push({ at: marker.at, event: marker.event });
      } finally {
        await file.close();
      }
    }
    return markers;
  } catch {
    return null;
  }
}
