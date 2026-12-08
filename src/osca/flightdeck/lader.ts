// Server-side reader for the local evidence side of the flight deck. Read-only against the Token Ledger
// data directory (the same journals the Ledger service ingests). Tolerant per source:
//   - every valid line is taken; every corrupted CLOSED line is reported with file and line number;
//   - a last line without a terminating newline is still being written and is WITHHELD (not an error),
//     exactly like the Ledger's own reader (it reads only up to the last newline);
//   - a time window is declared only for sources that were read completely (no parse error, nothing
//     withheld) — a partially read source is never presented as comparable.
// The Ollama archives (ollama-logs/) are not parsed by this component: the Ledger's own Ollama parser is
// the authoritative reader there, so the local side cannot cover that source. The comparison stays
// "not comparable" against the three-source total — the expected operational state per the acceptance.

import { readJsonlBerichte } from "./adapter/quellen.mjs";

export interface SourceText { datei: string; text: string | null }
export interface LaderResult {
  rows: Record<string, any[]>;           // per engine: the usable completion lines
  zeitfenster: Array<{ engine: string; von: number; bis: number }>;   // only fully read sources
  import_fehler: Array<{ datei: string; zeile?: number; grund: string }>;
  zurueckgestellt: number;               // withheld lines (open last line), visible but not an error
}

const QUELLEN: Array<{ engine: "inkling" | "strata"; datei: string }> = [
  { engine: "inkling", datei: "inkling-usage.jsonl" },
  { engine: "strata", datei: "strata-usage.jsonl" },
];

// `readText(name)` returns the file content or null when the file is missing/unreadable.
// Injected so tests can feed fixture responses without touching any real journal.
export function ladeQuellen(readText: (name: string) => string | null): LaderResult {
  const rows: Record<string, any[]> = { inkling: [], strata: [], ollama: [] };
  const zeitfenster: LaderResult["zeitfenster"] = [];
  const import_fehler: LaderResult["import_fehler"] = [];
  let zurueckgestellt = 0;
  for (const { engine, datei } of QUELLEN) {
    let text: string | null = null;
    try { text = readText(datei); } catch (e) {
      import_fehler.push({ datei, grund: `Datei nicht lesbar: ${e instanceof Error ? e.message : "unbekannter Fehler"}` });
      continue;
    }
    if (text === null) { import_fehler.push({ datei, grund: "Datei fehlt: diese Quelle wird nicht geliefert" }); continue; }
    const bericht = readJsonlBerichte(text, datei);
    rows[engine] = bericht.zeilen;
    import_fehler.push(...bericht.import_fehler.map((f: any) => ({ datei: f.datei ?? datei, zeile: f.zeile, grund: f.grund })));
    zurueckgestellt += bericht.zurueckgestellt ?? 0;
    const vollstaendig = !bericht.import_fehler.length && !bericht.zurueckgestellt && bericht.zeilen.length;
    if (vollstaendig) {
      const ts = bericht.zeilen.map((r: any) => (typeof r?.t === "number" ? r.t : NaN)).filter(Number.isFinite);
      if (ts.length) zeitfenster.push({ engine, von: Math.min(...ts), bis: Math.max(...ts) });
    }
  }
  return { rows, zeitfenster, import_fehler, zurueckgestellt };
}
