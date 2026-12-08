// N5-Nachweis (Abnahme ABNAHME-PI-NEO-INTEGRATION-RC67): Die neue Ledger-Karte hängt nicht mehr an
// /api/mobile. /api/mobile liefert 503, wenn der Neo-Hauptdienst (9463) nicht antwortet — aber
// /api/cockpit enthält denselben Datensatz, und die Cockpit-Seite rendert den Flight-Deck-Block
// (offizielle Summe, Abgleich, Modellzuordnung) auch dann. Alles auf freien Prüforten mit eigenem
// Ledger-Testdienst; kein produktiver Dienst, keine Schreibzugriffe, keine produktiven Ports.
import { describe, it, expect } from "vitest";
import http from "node:http";
import { CockpitHub } from "../src/osca/cockpit.js";
import { createMobileServer } from "../src/osca/mobile.js";

const RUN = 1_796_573_158_643;
const apiTokens = {
  ok: true, init: "2026-10-25", at: RUN + 15000,
  ranges: {
    h1: { requests: 1, inNew: 100, inTotal: 120, out: 20 }, h24: { requests: 10, inNew: 1000, inTotal: 1200, out: 200 },
    month: { requests: 100, inNew: 10000, inTotal: 12000, out: 2000 }, year: { requests: 1000, inNew: 100000, inTotal: 120000, out: 20000 },
    total: { from: RUN - 90 * 86400000, requests: 19940, inNew: 3100000, inTotal: 4100000, out: 520000 },
  },
  perDay: { inNew: 41000, out: 7000 }, archive: { files: 12, requests: 18000 },
  lastRun: RUN, lastError: null,
};

function freePort(): Promise<number> {
  return new Promise(r => { const t = http.createServer().listen(0, "127.0.0.1", () => { const p = (t.address() as any).port; t.close(() => r(p)); }); });
}
function get(port: number, path: string): Promise<{ code: number; body: string }> {
  return new Promise((res, rej) => http.get({ host: "127.0.0.1", port, path, headers: { host: `127.0.0.1:${port}` } },
    r => { let b = ""; r.on("data", (d: Buffer) => b += d); r.on("end", () => res({ code: r.statusCode || 0, body: b })); }).on("error", rej));
}

describe("/api/mobile-Ausfall separat · Ledger-Karte bei gültigem /api/cockpit", () => {
  // R1-Korrektur (Abnahme ABNAHME-PI-NEO-INTEGRATION-RC68): reine Quelltext-Reihenfolge war der
  // trügerische Maßstab – der Frühstart hat denselben Container per innerHTML geleert, die Karte war
  // im Browser weg. Maßgeblich ist jetzt: Kartenblock vorhanden, NEO-Hinweis wird vorangestellt bzw.
  // angehängt, und der Panel-Container wird niemals überschrieben. Die gerenderte Ansicht prüft
  // test/flightdeck-sys-panel.test.ts.
  it("Seite: Flight-Deck-Block vorhanden, NEO-Hinweis ohne Zerstörung des Containers", async () => {
    const { cockpitHtml } = await import("../src/osca/cockpit-page.js");
    const html = cockpitHtml("nonce");
    const fd = html.indexOf("FLIGHT DECK · OFFIZIELLE SUMME UND LOKALE MODELLZUORDNUNG");
    const neo = html.indexOf('hoff.textContent="NEO OFFLINE"');
    expect(fd).toBeGreaterThan(-1);
    expect(neo).toBeGreaterThan(-1);
    expect(fd).toBeLessThan(neo);
    expect(html).not.toMatch(/g\.innerHTML\s*=/);
  });

  it("Server: /api/mobile 503 (Neo-Hauptdienst nicht erreichbar), /api/cockpit gültig mit flightdeck", async () => {
    const ledger = http.createServer((_q, r) => { r.writeHead(200, { "Content-Type": "application/json" }); r.end(JSON.stringify(apiTokens)); });
    await new Promise<void>(r => ledger.listen(0, "127.0.0.1", r));
    const ledgerPort = (ledger.address() as any).port;
    const port = await freePort();
    const hub = new CockpitHub({
      sensorsBin: "/nonexistent/osca-sensors",        // Sensor startet nicht (Prüfling ohne Sensorik)
      upstream: "http://127.0.0.1:1",                 // Neo-Hauptdienst: bewusster Ausfall
      orcaBin: null,
      ledgerUrl: `http://127.0.0.1:${ledgerPort}`,    // eigener Ledger-Testdienst, nur lesend
      flightdeckDataDir: "/nonexistent-dir",          // Journals fehlen → Lokalseite meldet fehlende Quelle
      intervalMs: 100,
    } as any).start();
    const server = createMobileServer({ port, upstream: "http://127.0.0.1:1", cockpit: hub });
    await new Promise<void>(r => server.listen(port, "127.0.0.1", r));
    try {
      // Frame abwarten, bis pollLedger den Flight-Deck-Anteil aufgebaut hat.
      let frame: any = null;
      for (let i = 0; i < 40 && !(frame?.flightdeck?.offiziell); i++) { await new Promise(r => setTimeout(r, 100)); frame = hub.frame(); }
      expect(frame?.flightdeck?.offiziell?.requests).toBe(19940);
      const mobile = await get(port, "/api/mobile");
      expect(mobile.code).toBe(503);
      expect(JSON.parse(mobile.body).ok).toBe(false);
      const api = await get(port, "/api/cockpit");
      expect(api.code).toBe(200);
      const f = JSON.parse(api.body).flightdeck;
      expect(f.offiziell.requests).toBe(19940);
      expect(f.abgerufen_am).toBeTruthy();
      expect(f.letzter_einlauf_am).toBeTruthy();
      expect(f.abgerufen_am).not.toBe(f.letzter_einlauf_am);
      expect(f.abgleich.status).toBe("nicht vergleichbar");
      expect(f.import_fehler.some((x: any) => x.datei === "inkling-usage.jsonl" && /fehlt/.test(x.grund))).toBe(true);
      const page = await get(port, "/cockpit");
      expect(page.code).toBe(200);
      expect(page.body).toContain("FLIGHT DECK · OFFIZIELLE SUMME UND LOKALE MODELLZUORDNUNG");
    } finally { server.close(); hub.stop(); ledger.close(); }
  });
});
