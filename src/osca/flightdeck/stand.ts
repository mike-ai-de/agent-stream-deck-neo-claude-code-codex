// Mapping of the read-only Token Ledger response (GET http://127.0.0.1:9466/api/tokens = summary())
// into the flight-deck input field `ledger_stand` (`osca-token-ledger-summary/1`), exactly as the
// acceptance document `abnahme/ABNAHME-FLIGHTDECK-NACHARBEIT-LEDGERABGLEICH.md` prescribes:
//   schema      "osca-token-ledger-summary/1"
//   abgerufen_am  the retrieval time (this host's clock at the moment the response arrived), never `lastRun`
//   zeitfenster   { name: "total", von: ranges.total.from, bis: lastRun }; with lastRun null there is no
//                 completed window (bis null) — the retrieval time is never used as the window end
//   quellen       always ["ollama","strata","inkling"]: ranges.total sums all sources of the service and
//                 provides no per-source breakdown
//   summen        from ranges.total; a pure local count from journal lines never substitutes it
//   import        status "fehler" with last_error whenever lastError is set
// Never use the Ledger CLI here: `cli.js` calls ledger.run() and would write next to the service into the
// productive database. Only the service's GET /api/tokens is a pure read.

export interface LedgerStand {
  schema: "osca-token-ledger-summary/1";
  quelle: string;
  abgerufen_am: string;
  zeitfenster: { name: string; von: number | null; bis: number | null };
  quellen: string[];
  summen: { requests: number | null; inNew: number | null; inTotal: number | null; out: number | null } | null;
  import: { status: string; last_error: string | null; letzte_einlese: string | null };
}

const num = (v: unknown): number | null => typeof v === "number" && Number.isFinite(v) ? v : null;

// Returns null when the body is not a usable Ledger summary (service down, timeout, HTTP error, invalid
// JSON, ok !== true). The caller then reports "official total not available" — never a substitute number.
export function mapLedgerStand(body: unknown, abgerufenAm: string, ledgerUrl = "http://127.0.0.1:9466"): LedgerStand | null {
  if (!body || typeof body !== "object" || (body as any).ok !== true) return null;
  const b = body as any;
  const total = b.ranges?.total;
  if (!total) return null;
  const lastRun = num(b.lastRun);
  const lastError = typeof b.lastError === "string" && b.lastError ? b.lastError : null;
  return {
    schema: "osca-token-ledger-summary/1",
    quelle: `Token-Ledger (GET ${ledgerUrl.replace(/^https?:\/\//, "")} /api/tokens, read-only)`,
    abgerufen_am: abgerufenAm,
    zeitfenster: { name: "total", von: num(total.from), bis: lastRun },
    // GET /api/tokens sums all sources of the service without a per-source breakdown. Withholding the
    // sources would be as wrong as guessing one: all three are named, and the comparison logic then
    // requires a fully declared window per source on the local side.
    quellen: ["ollama", "strata", "inkling"],
    summen: { requests: num(total.requests), inNew: num(total.inNew), inTotal: num(total.inTotal), out: num(total.out) },
    import: {
      status: lastError ? "fehler" : "ok",
      last_error: lastError,
      // Stand of the last successful ingestion — separate from the retrieval time, null stays null.
      letzte_einlese: lastRun === null ? null : new Date(lastRun).toISOString(),
    },
  };
}
