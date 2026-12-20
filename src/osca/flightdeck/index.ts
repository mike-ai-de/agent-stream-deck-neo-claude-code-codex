// Flight-deck frame for the OSCA cockpit (server-side, read-only).
// Official side: the Token Ledger total from GET /api/tokens, mapped by stand.ts — the official total is
// ONLY ever this mapping; a count over journal lines never substitutes it.
// Local side: the accepted rc.67 view builder over the tolerantly read journals (lader.ts). The two sides
// stay separate: the official ledger total, the model breakdown from local evidence, and the comparison
// verdict (a pure Inkling breakdown against the three-source total is and remains "nicht vergleichbar").
// Retrieval time (abgerufen_am) and the last successful ingestion (letzter_einlauf_am = lastRun) stay
// separate fields end to end.

import { buildView } from "./adapter/modelluebersicht.mjs";
import { mapLedgerStand } from "./stand.js";
import { ladeQuellen, type LaderResult } from "./lader.js";

export interface FlightdeckFrame {
  offiziell: { requests: number | null; inTotal: number | null; out: number | null } | null;
  offizieller_grund: string;
  abgerufen_am: string | null;
  letzter_einlauf_am: string | null;
  fenster: { von: number | null; bis: number | null };
  quellen: string[];
  import: { status: string; last_error: string | null };
  abgleich: { status: string; grund: string; offiziell: number | null; gelesen: number | null };
  modellzuordnung: { status: string; anfragen: number; mit_modell: number; ohne_modell: number; grund: string };
  modelle: Array<{ name: string; requests: number; in_total: number; out: number }>;
  lokal_gelesen: number;
  import_fehler: Array<{ datei: string; zeile?: number; grund: string }>;
  zurueckgestellt: number;
}

export interface FlightdeckOptions {
  ledgerBody: unknown | null;      // last successful parsed GET /api/tokens body (never written by us)
  ledgerError: string | null;      // last failure reason (timeout, HTTP status, invalid JSON, service down)
  readText: (name: string) => string | null;
  ledgerUrl?: string;
  ledgerReceivedAt?: number | null;
  now?: number;                    // injectable clock for tests
}

export function flightdeckFrame(o: FlightdeckOptions): FlightdeckFrame {
  const abgerufenAm = new Date(o.now ?? Date.now()).toISOString();
  const geladen: LaderResult = ladeQuellen(o.readText);
  const input: any = {
    schema: "osca-flight-deck-input/1",
    now: abgerufenAm,
    completions: { inkling: geladen.rows.inkling, strata: geladen.rows.strata, ollama: geladen.rows.ollama,
      zeitfenster: geladen.zeitfenster },
    import_fehler: [...geladen.import_fehler],
  };
  const stand = o.ledgerBody !== null && o.ledgerBody !== undefined
    ? mapLedgerStand(o.ledgerBody, new Date(o.ledgerReceivedAt ?? o.now ?? Date.now()).toISOString(), o.ledgerUrl)
    : null;
  if (stand) {
    input.ledger_stand = stand;
    if (o.ledgerError) input.import_fehler.unshift({ datei: "GET /api/tokens",
      grund: `Letzter gültiger Ledger-Stand · aktuelle Abfrage: ${o.ledgerError}` });
  }
  else input.import_fehler.unshift({ datei: "GET /api/tokens",
    grund: `Ledger-Dienst nicht erreichbar (${o.ledgerError ?? "keine gültige Antwort"}): die offizielle Summe ist nicht verfügbar, ein Ersatzwert wird nicht gebildet` });
  const view = buildView(input);
  const vg = view.completions.ledger?.vergleich ?? {};
  const mz = view.completions.modellzuordnung ?? {};
  return {
    offiziell: view.completions.ledger?.summen
      ? { requests: view.completions.ledger.summen.requests, inTotal: view.completions.ledger.summen.in_total, out: view.completions.ledger.summen.out }
      : null,
    offizieller_grund: view.completions.ledger?.grund ?? "",
    abgerufen_am: view.completions.ledger?.abgerufen_am ?? null,
    letzter_einlauf_am: view.completions.ledger?.letzter_einlauf_am ?? null,
    fenster: view.completions.ledger?.zeitfenster ?? { von: null, bis: null },
    quellen: view.completions.ledger?.quellen ?? [],
    import: { status: view.completions.ledger?.import?.status ?? "unbekannt", last_error: view.completions.ledger?.import?.last_error ?? null },
    abgleich: {
      status: vg.status ?? "nicht bewertet", grund: vg.grund ?? "",
      offiziell: vg.offiziell?.requests ?? null, gelesen: vg.gelesen?.requests ?? null,
    },
    modellzuordnung: { status: mz.status ?? "unvollstaendig", anfragen: mz.anfragen ?? 0,
      mit_modell: mz.mit_modell ?? 0, ohne_modell: mz.ohne_modell ?? 0, grund: mz.grund ?? "" },
    modelle: (view.completions.by_model ?? []).map((m: any) => ({ name: m.name ?? m.weight_id, requests: m.requests, in_total: m.in_total, out: m.out })),
    lokal_gelesen: view.completions.rows ?? 0,
    import_fehler: view.import_fehler ?? [],
    zurueckgestellt: geladen.zurueckgestellt,
  };
}
