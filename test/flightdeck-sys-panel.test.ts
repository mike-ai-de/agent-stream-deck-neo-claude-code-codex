// R1-Regressionstest (Befund R1 aus abnahme/ABNAHME-PI-NEO-INTEGRATION-RC68.md).
//
// Geprüft wird die GERENDERTERE SYS-Ansicht, nicht die Reihenfolge im Quelltext.
// Fall: /api/mobile liefert 503 (Neo-Hauptdienst nicht erreichbar), /api/cockpit liefert einen
// gültigen Rahmen mit flightdeck-Anteil. Erwartung: die Ledger-Karte (offizielle Summe, Abgleich,
// Modellzuordnung) UND der Hinweis „NEO OFFLINE" sind gleichzeitig im Panel sichtbar.
//
// Vorgehen: Der Seitencode ist ein Inline-Gerüst ohne Modulimport. Deshalb wird genau die Funktion
// sysView() aus dem gerenderten Seiten-Gerüst extrahiert und gegen ein minimales DOM-Stück laufen
// gelassen. Das Stück bildet die entscheidenden DOM-Regeln nach:
//   · textContent = ""   ersetzt alle Kinder durch einen Textknoten (leerer Text) – wie im echten DOM,
//   · innerHTML  = "<…>" ersetzt den Inhalt vollständig (Mechanismus des damaligen Fehlers),
//   · appendChild / insertBefore fügen Kinder hinzu, bestehende bleiben stehen.
// Einzige Prüfaufbereitung am Quelltext: der verschluckende Fehlerpfad `.catch(function(){});` wird
// abgefangen und gemeldet – sonst könnte ein Fehler die Prüfung blind grün machen.
import { describe, it, expect } from "vitest";

interface Knoten { tag: string; text?: string; className?: string; children: Knoten[]; }
interface StubEl extends Knoten {
  style: Record<string, string>; attrs: Record<string, string>;
  appendChild(c: Knoten): Knoten; insertBefore(c: Knoten, ref: Knoten | null): Knoten;
  setAttribute(k: string, v: string): void; textContent: string; innerHTML: string; firstChild: Knoten | null;
}

function textNode(text: string): Knoten { return { tag: "#text", text, children: [] }; }

function stubElement(tag: string): StubEl {
  const node: any = {
    tag, className: "", style: {}, attrs: {}, children: [],
    appendChild(c: Knoten) { node.children.push(c); return c; },
    insertBefore(c: Knoten, ref: Knoten | null) {
      const i = ref ? node.children.indexOf(ref) : -1;
      if (i < 0) node.children.push(c); else node.children.splice(i, 0, c);
      return c;
    },
    setAttribute(k: string, v: string) { node.attrs[k] = v; },
    get firstChild() { return node.children[0] ?? null; },
  };
  Object.defineProperty(node, "textContent", {
    get() { return node.children.map((c: Knoten) => c.tag === "#text" ? c.text! : textOf(c)).join(""); },
    set(wert: string) { node.children = [textNode(wert)]; },
  });
  Object.defineProperty(node, "innerHTML", {
    get() { return textOf(node); },
    set(html: string) {
      // Der echte Parser erzeugt ein Elementkind mit dem Text zwischen den Tags.
      const kind = stubElement("div");
      kind.children = [textNode(String(html).replace(/<[^>]*>/g, ""))];
      node.children = [kind];
    },
  });
  return node as StubEl;
}

function textOf(node: Knoten): string {
  const teile = node.children.map(c => c.tag === "#text" ? c.text! : textOf(c));
  return teile.filter(t => t !== "").join("\n");
}

function extractClientFunction(html: string, name = "sysView"): string {
  const marker = `function ${name}(){`;
  const start = html.indexOf(marker);
  if (start < 0) throw new Error("sysView nicht im Seiten-Gerüst gefunden");
  let tiefe = 0, i = start + marker.length - 1;
  for (; i < html.length; i++) {
    if (html[i] === "{") tiefe++;
    else if (html[i] === "}") { tiefe--; if (tiefe === 0) break; }
  }
  if (tiefe !== 0) throw new Error("sysView-Gerüst nicht abgeschlossen");
  return html.slice(start, i + 1);
}

const flugdeck = {
  schema: "osca-token-ledger-summary/1",
  offiziell: { requests: 19870, inTotal: 18100000, out: 1500000 },
  abgerufen_am: "2026-12-08T12:39:58.677Z", letzter_einlauf_am: "2026-12-08T12:39:46.615Z",
  fenster: { name: "total", von: 1, bis: 2 }, quellen: ["ollama", "strata", "inkling"],
  import: { status: "ok", last_error: null },
  abgleich: { status: "nicht vergleichbar", grund: "Für die Quelle ollama ist kein eigenes Zeitfenster der übergebenen Zeilen deklariert", offiziell: 19870, gelesen: 12 },
  modellzuordnung: { status: "unvollstaendig", anfragen: 12, mit_modell: 0, ohne_modell: 12, grund: "12 ohne Modellzuordnung" },
  modelle: [{ name: "inkling-2-mini", requests: 6, in_total: 2130, out: 270 }],
  lokal_gelesen: 12, import_fehler: [], zurueckgestellt: 0,
};

const rahmenVoll = {
  flightdeck: flugdeck,
  tokens: { init: "2026-10-25", ranges: {
    h1: { inNew: 1200, out: 800, inTotal: 9000, requests: 12 },
    h24: { inNew: 24000, out: 16000, inTotal: 180000, requests: 240 },
    month: { inNew: 500000, out: 300000, inTotal: 4000000, requests: 5000 },
    year: { inNew: 1800000, out: 1500000, inTotal: 20000000, requests: 18000 },
    total: { inNew: 2100000, out: 1500000, inTotal: 18100000, requests: 19870 } } },
  pages: [{ name: "SYS", tiles: [{ module: "sys.cpu", title: "CPU", lines: ["10 % · ALL CORES"], footer: "OK", quality: "live" }] }],
};

interface Ansicht { text: string; kinder: number; titel: string; gerufen: string[]; schluckfehler: string; }

async function sysAnsicht(mobileAntwort: any, rahmen: any): Promise<Ansicht> {
  const { cockpitHtml } = await import("../src/osca/cockpit-page.js");
  const seite = cockpitHtml("pruef-nonce");
  let quelltext = extractClientFunction(seite);
  const aufbereitet = quelltext.replace(".catch(function(){});",
    ".catch(function(e){globalThis.__schluckfehler=String((e&&e.stack)||e);});");
  if (aufbereitet === quelltext) throw new Error("Erwarteter verschluckender Fehlerpfad nicht gefunden – Prüfaufbereitung anpassen");
  quelltext = aufbereitet;

  const sysG = stubElement("div"), sysT = stubElement("div"), gerufen: string[] = [];
  const dokument = {
    createElement: (t: string) => stubElement(t),
    querySelectorAll: () => [] as any,
    addEventListener: () => {},
    getElementById: () => null,
  };
  const fetchStub = (url: string) => { gerufen.push(url); return Promise.resolve({ json: () => Promise.resolve(mobileAntwort) }); };
  const $ = (id: string) => (id === "sysG" ? sysG : id === "sysT" ? sysT : stubElement("div"));
  const C = { yellow: "#ffd23f", red: "#e84747" }, pad = (n: number) => String(n).padStart(2, "0"), wall = () => {};
  const errichter = new Function("document", "fetch", "$", "data", "C", "pad", "wall", "setInterval", "clearInterval",
    extractClientFunction(seite, "ledgerWarning") + "\n" + quelltext + "\nreturn sysView;");
  const sysView = (errichter as any)(dokument, fetchStub, $, rahmen, C, pad, wall, () => 0, () => {});
  sysView();
  // sysView() gibt das Versprechen nicht zurück; die Kette läuft als Mikroaufgabe.
  // Eine Makroaufgabe schließt die gesamte Kette (fetch → json → render → catch) ab.
  await new Promise(r => setImmediate(r));
  return {
    text: textOf(sysG), kinder: sysG.children.length, titel: sysT.textContent,
    gerufen, schluckfehler: String((globalThis as any).__schluckfehler ?? ""),
  };
}

describe("SYS-Panel: Ledger-Karte und NEO-Hinweis gleichzeitig (R1)", () => {
  it("Seiten-Gerüst überschreibt den Panel-Container nicht mehr per innerHTML", async () => {
    const { cockpitHtml } = await import("../src/osca/cockpit-page.js");
    const quelltext = extractClientFunction(cockpitHtml("pruef-nonce"));
    expect(quelltext).not.toMatch(/g\.innerHTML\s*=/);
    expect(quelltext).toMatch(/function sysView\(\)\{fetch\("\/api\/mobile"/);
    // Der SYS-Umschalter ruft sysView() auf – ohne diesen Aufruf wäre die geprüfte Funktion irrelevant.
    expect(cockpitHtml("pruef-nonce")).toMatch(/\$\("bSys"\)\.onclick=[^\n]*sysView\(\)/);
  });

  it("/api/mobile 503: Ledger-Karte mit offizieller Summe und Hinweis NEO OFFLINE sichtbar", async () => {
    const ansicht = await sysAnsicht({ ok: false, error: "Neo-Dienst nicht erreichbar" }, rahmenVoll);
    expect(ansicht.schluckfehler, "verschluckter Fehler im Panel-Pfad").toBe("");
    expect(ansicht.gerufen).toContain("/api/mobile");
    // Karte vollständig vorhanden …
    expect(ansicht.text).toContain("FLIGHT DECK · OFFIZIELLE SUMME UND LOKALE MODELLZUORDNUNG");
    expect(ansicht.text).toContain("OFFIZIELLE SUMME (LEDGER)");
    expect(ansicht.text).toContain("19.870 REQUESTS · IN 18.100.000 · OUT 1.500.000");
    expect(ansicht.text).toContain("ABGLEICH OFFIZIELL ↔ LOKAL");
    expect(ansicht.text).toContain("NICHT VERGLEICHBAR");
    expect(ansicht.text).toContain("lokal gelesen 12");
    expect(ansicht.text).toContain("MODELLZUORDNUNG (LOKAL)");
    expect(ansicht.text).toContain("MODELL · inkling-2-mini");
    // … und der Hinweis daneben, nicht darüber.
    expect(ansicht.text).toContain("NEO OFFLINE");
    expect(ansicht.kinder).toBeGreaterThanOrEqual(6);
    expect(ansicht.text.indexOf("NEO OFFLINE")).toBeLessThan(ansicht.text.indexOf("FLIGHT DECK ·"));
    expect(ansicht.titel).toBe("SYSTEM STATUS · NEO OFFLINE");
  });

  it("Neo-Hauptdienst erreichbar: Karte ohne NEO OFFLINE, Tokens und Seiten wie bisher", async () => {
    const ansicht = await sysAnsicht({ ok: true, version: "0.3.1-osca.1", pages: rahmenVoll.pages }, rahmenVoll);
    expect(ansicht.schluckfehler, "verschluckter Fehler im Panel-Pfad").toBe("");
    expect(ansicht.text).toContain("FLIGHT DECK · OFFIZIELLE SUMME UND LOKALE MODELLZUORDNUNG");
    expect(ansicht.text).toContain("19.870 REQUESTS · IN 18.100.000 · OUT 1.500.000");
    expect(ansicht.text).toContain("TOKENS · SINCE 2026-10-25");
    expect(ansicht.text).toContain("IN 2.100.000 · OUT 1.500.000");
    expect(ansicht.text).toContain("CPU");
    expect(ansicht.text).not.toContain("NEO OFFLINE");
    expect(ansicht.titel).toBe("SYSTEM STATUS · v0.3.1-osca.1");
  });

  it("zeigt die letzte offizielle Summe mit Alter auch bei getrenntem Neo-Hauptdienst", async () => {
    const ansicht = await sysAnsicht({ ok: false }, {
      ...rahmenVoll, tokenStatus: { state: "offline", ageMs: 125000 },
    });
    expect(ansicht.schluckfehler).toBe("");
    expect(ansicht.text).toContain("LEDGER OFFLINE · 2 min ALT");
    expect(ansicht.text).toContain("19.870 REQUESTS · IN 18.100.000 · OUT 1.500.000");
  });

  it("Ohne Cockpit-Rahmen: nur der Hinweis, keine ersponnene Summe", async () => {
    const ansicht = await sysAnsicht({ ok: false, error: "Neo-Dienst nicht erreichbar" }, null);
    expect(ansicht.schluckfehler, "verschluckter Fehler im Panel-Pfad").toBe("");
    expect(ansicht.text).toBe("NEO OFFLINE");
    expect(ansicht.text).not.toMatch(/REQUESTS/);
  });
});
