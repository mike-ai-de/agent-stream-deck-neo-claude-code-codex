import { chmod, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { hookMetadata, writeAgyMarker } from "../scripts/osca-agy-hook.js";
import { agyState, readAgyMarkers } from "../src/osca/agy-activity.js";
import { cockpitFrame, parseSensorLine } from "../src/osca/cockpit.js";
import { cockpitHtml } from "../src/osca/cockpit-page.js";

const id = "ec33ebf9-0cba-4100-8142-c61503f6c587";
const id2 = "ed33ebf9-0cba-4100-8142-c61503f6c588";
const path = `~/.gemini/antigravity/brain/${id}/.system_generated/logs/transcript.jsonl`;
const now = Date.now();
const launch = now - 700_000;

describe("Antigravity App lifecycle", () => {
  it.each([
    ["PreInvocation", undefined, "model"],
    ["PostInvocation", undefined, "between"],
    ["Stop", false, "between"],
    ["Stop", undefined, "between"],
    ["Stop", true, "idle"],
  ])("maps %s with fullyIdle=%s to %s", (hookEventName, fullyIdle, event) => {
    const input = JSON.stringify({ lastUserInput: 'synthetic "hookEventName": "Stop"',
      toolCall: { fullyIdle: true, conversationId: id2 }, transcriptPath: path, hookEventName, fullyIdle, conversationId: id });
    expect(hookMetadata(input)).toEqual({ id, event });
  });

  it("recognizes App lifecycle events when the private transcript filename changes", () => {
    const payload = { hookEventName: "PreInvocation", conversationId: id };
    const appPath = `/Users/test-user/.gemini/antigravity/brain/${id}/example.storage`;
    expect(hookMetadata(JSON.stringify({ ...payload, transcriptPath: appPath }))).toEqual({ id, event: "model" });
    expect(hookMetadata(JSON.stringify({ ...payload, transcriptPath: appPath.replace(id, id2) }))).toBeNull();
    expect(hookMetadata(JSON.stringify({ ...payload, transcriptPath: appPath.replace("example.storage", "../../unrelated") }))).toBeNull();
  });

  it("rejects CLI/IDE paths, a nested event, duplicate evidence and truncated input", () => {
    const payload = { hookEventName: "PreInvocation", conversationId: id, transcriptPath: path };
    for (const suffix of ["-cli", "-ide"]) {
      expect(hookMetadata(JSON.stringify({ ...payload, transcriptPath: path.replace("/antigravity/", "/antigravity" + suffix + "/") }))).toBeNull();
    }
    const input = JSON.stringify(payload);
    expect(hookMetadata(JSON.stringify({ payload }))).toBeNull();
    expect(hookMetadata(input.slice(0, -1))).toBeNull();
    expect(hookMetadata(input.slice(0, -1) + ',"hookEventName":"Stop"}')).toBeNull();
  });

  it("keeps presence, unknown activity and verified closure distinct", () => {
    expect(agyState(undefined, [], now)).toBe("UNKNOWN");
    expect(agyState(launch, null, now)).toBe("UNKNOWN");
    expect(agyState(launch, [], now)).toBe("OPEN");
    expect(agyState(0, [{ at: now - 1, event: "model" }], now)).toBe("CLOSED");
    expect(agyState(launch, [{ at: launch - 1, event: "model" }], now)).toBe("OPEN");
    expect(agyState(launch, [{ at: now + 1, event: "model" }], now)).toBe("UNKNOWN");
    expect(agyState(launch, [{ at: now - 300_000, event: "idle" }], now)).toBe("OPEN");
    expect(agyState(launch, [{ at: now - 60_000, event: "model" }], now)).toBe("UNKNOWN");
  });

  it("preserves concurrent activity and requires complete observed stops for idle", async () => {
    const temporary = await mkdtemp(join(tmpdir(), "osca-agy-test-"));
    const dir = join(temporary, "markers");
    try {
      expect(await readAgyMarkers(dir, launch)).toEqual([]);
      const set = (id: string, event: "idle" | "model" | "between") => writeAgyMarker(dir, { id, event }, now - 1);
      const state = async () => agyState(launch, await readAgyMarkers(dir, launch), now);
      await Promise.all([set(id, "idle"), set(id2, "model")]);
      expect(await state()).toBe("WORKING");
      await set(id2, "between");
      expect(await state()).toBe("UNKNOWN");
      await set(id2, "idle");
      expect(await state()).toBe("IDLE");
      await chmod(dir, 0o755);
      expect(await state()).toBe("UNKNOWN");
      await chmod(dir, 0o700);
      const fake = join(dir, "a".repeat(64) + ".json");
      const unrelated = join(temporary, "unrelated");
      await writeFile(unrelated, "synthetic");
      await symlink(unrelated, fake);
      expect(await state()).toBe("UNKNOWN");
    } finally { await rm(temporary, { recursive: true, force: true }); }
  });

  it("adds only a public state/lamp and keeps Usage independent of activity", () => {
    const quota = (remaining: number) => ({ windows: [{ label: "5h", remaining, reset: null }] });
    const status = { snapshot: { agyGeminiQuota: quota(72), agyClaudeGptQuota: quota(41) } };
    const inputs = { llm: null, orca: null, now, status };
    const opened = cockpitFrame({ ...inputs, sensors: parseSensorLine(JSON.stringify({ t: now, agyLaunch: launch })) });
    expect(opened.agents.agy).toEqual({ state: "OPEN", lamp: "idle" });
    expect(opened.quota.agyGemini.h5.remaining).toBe(72);
    expect(opened.quota.agyClaudeGpt.h5.remaining).toBe(41);
    const stale = cockpitFrame({ ...inputs, sensors: { t: now - 5000, agyLaunch: launch }, agyMarkers: [{ at: now - 1, event: "model" }] });
    expect(stale.agents.agy).toEqual({ state: "UNKNOWN", lamp: "unknown" });
    expect(stale.quota).toEqual(opened.quota);
    expect(JSON.stringify(opened)).not.toContain("agyLaunch");
    expect(parseSensorLine(JSON.stringify({ t: now, agyLaunch: -1 }))?.agyLaunch).toBeUndefined();
    const ids = [...cockpitHtml("test").matchAll(/id="l-([a-z]+)"/g)].map(match => match[1]);
    expect(ids).toEqual(["claude", "codex", "agy", "hermes", "orca", "pi"]);
  });
});
