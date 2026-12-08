// Flight-Deck-Integration rc.67 in Neo (isoliert, lesend).
// Prüft: Adapter-Identität zum gegengeprüften rc.67-Kandidaten, die Abbildung GET /api/tokens →
// ledger_stand (Fenster bis lastRun, Abrufzeit getrennt, drei Quellen), die Getrenntheit von
// offizieller Summe und lokaler Modellaufschlüsselung, „nicht vergleichbar“ für die reine
// Inkling/Strata-Lokalseite gegen die Gesamtsumme aus drei Engines sowie die Testantworten
// Ausfall, Importfehler und noch offene letzte Journalzeile.
// Keine echten Dienste, keine produktiven Dateien: alle Antworten sind Testfixtures auf Ports 0.
import { describe, it, expect } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mapLedgerStand } from "../src/osca/flightdeck/stand.js";
import { flightdeckFrame } from "../src/osca/flightdeck/index.js";
import { ladeQuellen } from "../src/osca/flightdeck/lader.js";
import { fetchJson } from "../src/osca/io.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

// ---------------------------------------------------------------- Adapter-Identität (rc.67-Kandidat, gegengeprüft)
const ERWARTET = {
  "modelluebersicht.mjs": "8bd30ab98ddf048361642188d96787c59844f7a9a2c1a4cbf05f956485a074d8",
  "quellen.mjs": "8e2d74c23a96fc80a2057d692c42a778ec9ea1c24ea7bb4aee5c19dfde27a936",
  "nachweise.mjs": "826e8d0da16d0935f52641da9de8aa8991a6199f2b2464a1b17a2c60174a3600",
};
describe("Adapter-Identität", () => {
  for (const [name, sha] of Object.entries(ERWARTET)) it(`${name} = rc.67-Kandidat`, () => {
    const file = path.join(ROOT, "src/osca/flightdeck/adapter", name);
    expect(crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex")).toBe(sha);
  });
});

// ---------------------------------------------------------------- Testantwort GET /api/tokens (echte Form)
const RUN = 1_796_573_158_643, ABFRAGE = RUN + 15000;
const apiTokens = (extra: Record<string, unknown> = {}) => ({
  ok: true, init: "2026-10-25", at: ABFRAGE,
  ranges: {
    h1: { requests: 4, inNew: 1200, inTotal: 1400, out: 300 },
    h24: { requests: 60, inNew: 9000, inTotal: 12000, out: 2000 },
    month: { requests: 900, inNew: 150000, inTotal: 200000, out: 30000 },
    year: { requests: 19000, inNew: 3000000, inTotal: 4000000, out: 500000 },
    total: { from: 1792879200000, requests: 19940, inNew: 3100000, inTotal: 4100000, out: 520000 },
  },
  perDay: { inNew: 41000, out: 7000 }, archive: { files: 12, requests: 18000 },
  lastRun: RUN, lastError: null, ...extra,
});

describe("mapLedgerStand · GET /api/tokens → ledger_stand (Abbildung nach Abnahme)", () => {
  it("Fenster endet am letzten Einlauf (lastRun), Abrufzeit bleibt getrennt, alle drei Quellen genannt", () => {
    const stand = mapLedgerStand(apiTokens(), new Date(ABFRAGE).toISOString())!;
    expect(stand.schema).toBe("osca-token-ledger-summary/1");
    expect(stand.quellen).toEqual(["ollama", "strata", "inkling"]);
    expect(stand.zeitfenster).toEqual({ name: "total", von: 1792879200000, bis: RUN });
    expect(stand.abgerufen_am).toBe(new Date(ABFRAGE).toISOString());
    expect(stand.import.letzte_einlese).toBe(new Date(RUN).toISOString());
    expect(stand.abgerufen_am).not.toBe(stand.import.letzte_einlese);
    expect(stand.import.status).toBe("ok");
    expect(stand.summen!.requests).toBe(19940);
  });
  it("lastError gesetzt: Importstatus fehler, lastRun null heißt kein abgeschlossenes Fenster", () => {
    const stand = mapLedgerStand(apiTokens({ lastRun: null, lastError: "Expected ',' or '}' after property value in JSON at position 54",
      ranges: { ...apiTokens().ranges, total: { from: 1792879200000, requests: 0, inNew: 0, inTotal: 0, out: 0 } } }), new Date(ABFRAGE).toISOString())!;
    expect(stand.import.status).toBe("fehler");
    expect(stand.import.last_error).toMatch(/position 54/);
    expect(stand.zeitfenster.bis).toBeNull();
    expect(stand.import.letzte_einlese).toBeNull();
  });
  it("unbrauchbare Antworten ergeben null (kein Stand, keine Ersatzzahl)", () => {
    for (const bad of [null, undefined, {}, { ok: false }, { ok: true }, "text"])
      expect(mapLedgerStand(bad, new Date(ABFRAGE).toISOString())).toBeNull();
  });
});

// ---------------------------------------------------------------- Lader: offene vs. beschädigte Zeile
const inklingZeile = (id: string, t: number, inNew: number, out: number) =>
  JSON.stringify({ id, t, model: "inkling-2-mini", inNew, inTotal: inNew + 10, out });
const INKLING_OK = ["0f1e2d3c-0000-4000-8000-000000000001", "0f1e2d3c-0000-4000-8000-000000000002", "0f1e2d3c-0000-4000-8000-000000000003"]
  .map((id, i) => inklingZeile(id, RUN - (i + 1) * 1000, 100 + i, 10 + i)).join("\n") + "\n";
const STRATA_OK = ["aabbccddeeff", "001122334455"].map((id, i) =>
  JSON.stringify({ id, t: RUN - (i + 1) * 900, inNew: 50 + i, inTotal: 60 + i, out: 5 + i })).join("\n") + "\n";

describe("Lader · noch offene letzte Zeile vs. beschädigte abgeschlossene Zeile", () => {
  it("offene letzte Zeile (kein Zeilenumbruch) wird zurückgestellt, nicht als Fehler gemeldet", () => {
    const offen = INKLING_OK + '{"id":"0f1e2d3c-9999-4000-8000-000000000009","t":17966';
    const r = ladeQuellen(n => n === "inkling-usage.jsonl" ? offen : n === "strata-usage.jsonl" ? STRATA_OK : null);
    expect(r.rows.inkling.length).toBe(3);
    expect(r.import_fehler).toEqual([]);
    expect(r.zurueckgestellt).toBe(1);
    // Für eine unvollständig gelesene Quelle wird kein Zeitfenster deklariert.
    expect(r.zeitfenster.find(z => z.engine === "inkling")).toBeUndefined();
    expect(r.zeitfenster.find(z => z.engine === "strata")).toBeTruthy();
  });
  it("beschädigte abgeschlossene Zeile wird mit Datei und Zeilennummer gemeldet", () => {
    const kaputt = INKLING_OK.split("\n"); kaputt.splice(1, 0, '{"id":"ab","t":');
    const r = ladeQuellen(n => n === "inkling-usage.jsonl" ? kaputt.join("\n") + "\n" : n === "strata-usage.jsonl" ? STRATA_OK : null);
    expect(r.rows.inkling.length).toBe(3);
    expect(r.import_fehler.length).toBe(1);
    expect(r.import_fehler[0].datei).toBe("inkling-usage.jsonl");
    expect(r.import_fehler[0].zeile).toBe(2);
    expect(r.import_fehler[0].grund).toMatch(/kein gültiges JSON/);
  });
  it("fehlende Datei: Quelle wird nicht geliefert (meldbar, kein Abbruch)", () => {
    const r = ladeQuellen(n => n === "inkling-usage.jsonl" ? INKLING_OK : null);
    expect(r.rows.strata).toEqual([]);
    expect(r.import_fehler.some(f => f.datei === "strata-usage.jsonl" && /fehlt/.test(f.grund))).toBe(true);
  });
});

// ---------------------------------------------------------------- Frame: getrennte Anzeige und Fälle
const build = (over: Partial<Parameters<typeof flightdeckFrame>[0]> = {}) => flightdeckFrame({
  ledgerBody: apiTokens(), ledgerError: null,
  readText: n => n === "inkling-usage.jsonl" ? INKLING_OK : n === "strata-usage.jsonl" ? STRATA_OK : null,
  now: ABFRAGE, ...over,
});

describe("flightdeckFrame · offizielle Summe und lokale Modellaufschlüsselung getrennt", () => {
  it("Betriebszustand: offizielle Gesamtsumme sichtbar, reine Inkling/Strata-Lokalseite bleibt nicht vergleichbar", () => {
    const f = build();
    expect(f.offiziell!.requests).toBe(19940);                       // ausschließlich aus GET /api/tokens
    expect(f.abgerufen_am).toBe(new Date(ABFRAGE).toISOString());
    expect(f.letzter_einlauf_am).toBe(new Date(RUN).toISOString());  // getrennt, nicht die Abrufzeit
    expect(f.import.status).toBe("ok");
    expect(f.lokal_gelesen).toBe(5);
    expect(f.abgleich.status).toBe("nicht vergleichbar");
    expect(f.abgleich.grund).toMatch(/Für die Quelle ollama ist kein eigenes Zeitfenster/);
    expect(f.abgleich.grund).toMatch(/deckt nicht alle Quellen/);
    expect(f.modellzuordnung.status).toBe("unvollstaendig");
  });
  it("Ausfall des Ledger-Dienstes: offizielle Summe nicht verfügbar, keine Ersatzzahl, lokale Zählung bleibt eigene Zählung", () => {
    const f = build({ ledgerBody: null, ledgerError: "fetch failed" });
    expect(f.offiziell).toBeNull();
    expect(f.abgerufen_am).toBeNull();
    expect(f.abgleich.status).toBe("nicht bewertet");
    expect(f.lokal_gelesen).toBe(5);
    expect(f.import_fehler[0].datei).toBe("GET /api/tokens");
    expect(f.import_fehler[0].grund).toMatch(/Ledger-Dienst nicht erreichbar \(fetch failed\)/);
    expect(f.import_fehler[0].grund).toMatch(/Ersatzwert wird nicht gebildet/);
  });
  it("Importfehler im Ledger: bestätigte Summe bleibt offiziell (auch 0), Vergleich nicht vergleichbar, beide Zahlen sichtbar", () => {
    const kaputt = INKLING_OK.split("\n"); kaputt.splice(1, 0, '{"id":"0f1e2d3c-0000-4000-8000-000000000002","t":17966');
    const f = build({
      ledgerBody: apiTokens({ lastRun: null, lastError: "Expected ',' or '}' after property value in JSON at position 54 (line 1 column 55)",
        ranges: { ...apiTokens().ranges, total: { from: 1792879200000, requests: 0, inNew: 0, inTotal: 0, out: 0 } } }),
      readText: n => n === "inkling-usage.jsonl" ? kaputt.join("\n") + "\n" : n === "strata-usage.jsonl" ? STRATA_OK : null,
    });
    expect(f.import.status).toBe("fehler");
    expect(f.import.last_error).toMatch(/position 54/);
    expect(f.letzter_einlauf_am).toBeNull();
    expect(f.abgleich.status).toBe("nicht vergleichbar");
    expect(f.abgleich.offiziell).toBe(0);
    expect(f.abgleich.gelesen).toBe(5);
    expect(f.modellzuordnung.status).toBe("unvollstaendig");
    expect(f.import_fehler.some(x => x.datei === "inkling-usage.jsonl" && x.zeile === 2)).toBe(true);
  });
  it("offene letzte Journalzeile: sichtbar zurückgestellt, Import bleibt ohne Fehlermeldung dafür", () => {
    const offen = INKLING_OK + '{"id":"0f1e2d3c-9999-4000-8000-000000000009","t":17966';
    const f = build({ readText: n => n === "inkling-usage.jsonl" ? offen : n === "strata-usage.jsonl" ? STRATA_OK : null });
    expect(f.zurueckgestellt).toBe(1);
    expect(f.import_fehler.filter(x => x.datei === "inkling-usage.jsonl")).toEqual([]);
    expect(f.lokal_gelesen).toBe(5);
  });
  it("Lückhafte Quelle: mit Importfehler in der Datei bleibt die Modellaufschlüsselung unvollständig (N3)", () => {
    // Vollständiger N3-Fall (alle lokalen Zeilen zugeordnet) steht in der rc.67-Suite des Kandidaten;
    // hier der Integrationsnachweis: fehlerhafte Journaldatei ⇒ Aufschlüsselung nie „vollständig“.
    const kaputt = INKLING_OK.split("\n"); kaputt.splice(2, 0, '{"id":"ab",');
    const f = build({
      readText: n => n === "inkling-usage.jsonl" ? kaputt.join("\n") + "\n" : n === "strata-usage.jsonl" ? STRATA_OK : null,
    });
    expect(f.lokal_gelesen).toBe(5);
    expect(f.import_fehler.some(x => x.datei === "inkling-usage.jsonl" && x.zeile === 3)).toBe(true);
    expect(f.modellzuordnung.status).toBe("unvollstaendig");
    expect(f.abgleich.status).toBe("nicht vergleichbar");
  });
});

// ---------------------------------------------------------------- serverseitiger lesender HTTP-Pfad
describe("lesender Zugriff GET /api/tokens über die serverseitige Komponente", () => {
  it("echter HTTP-Lesepfad: fetchJson + mapLedgerStand gegen einen Testserver (Port 0)", async () => {
    const server = http.createServer((req, res) => {
      if (req.url === "/api/tokens") { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(apiTokens())); return; }
      if (req.url === "/kaputt") { res.writeHead(500); res.end("internal"); return; }
      res.writeHead(404); res.end();
    });
    await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as any).port}`;
    try {
      const stand = mapLedgerStand(await fetchJson(`${base}/api/tokens`, 2000), new Date(ABFRAGE).toISOString())!;
      expect(stand.summen!.requests).toBe(19940);
      expect(stand.zeitfenster.bis).toBe(RUN);
      await expect(fetchJson(`${base}/kaputt`, 2000)).rejects.toThrow(/HTTP 500/);
      const f = build({ ledgerBody: null, ledgerError: "HTTP 500" });
      expect(f.offiziell).toBeNull();
    } finally { server.close(); }
  });
});
