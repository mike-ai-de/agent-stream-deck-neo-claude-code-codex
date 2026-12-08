// Normalisierer: Rohformate der Engines → Beobachtungen `osca-engine-observation/1` (siehe ../SCHNITTSTELLE.md).
// Reine Funktionen ohne Netz und Uhr. Die Abfrage selbst (fetch auf Loopback) bleibt beim Flight Deck.

import { OBSERVATION_SCHEMA, IDENTITY_SCHEMA, KIT_RUN_SCHEMA, KENNZEICHNUNG_BESTEHENDER_WEG,
  KENNZEICHNUNG_BEARBEITERLAUF } from './modelluebersicht.mjs';

// Schema des dauerhaften Bearbeiterlauf-Belegs, den das Kit je Start schreibt
// (.mike-kit/runs/bearbeiterlaeufe/<kit_request_id>.json, Kit rc.65).
export const BEARBEITER_LAUF_SCHEMA = 'osca-kit-bearbeiterlauf/1';

const count = n => (Number.isSafeInteger(n) && n >= 0 ? n : null);
const rate = n => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null);

// Toleranter JSONL-Leser (Nacharbeit rc.66, Befund B2 der Abnahme): eine beschädigte Zeile wirft nicht mehr.
// Alle gültigen Zeilen werden übernommen; jede verworfene Zeile geht als import_fehler mit Datei und
// Zeilennummer in den Fehlerpool. Aufruf: readJsonl(text, datei, fehlerPool) – ohne datei-Pool
// (readJsonl(text)) bleibt der Rückgabewert die reine Zeilenliste; beschädigte Zeilen werden dann über
// einen dritten Argument-Pool gesammelt oder sind mit readJsonlBerichte vollständig auswertbar.
export function readJsonl(text, datei = null, fehlerPool = null) {
  const { zeilen, import_fehler } = readJsonlBerichte(text, datei);
  if (fehlerPool) fehlerPool.push(...import_fehler);
  return zeilen;
}

// Vollständige Auswertung: { zeilen, import_fehler, zurueckgestellt }. Für Lader, die die Fehler selbst weiterreichen.
// rc.67 (Abnahme-Hinweis G): Eine letzte Zeile ohne abschließenden Zeilenumbruch ist noch nicht fertig
// geschrieben (der Proxy schreibt gerade). Sie wird wie im Ledger zurückgestellt (gelesen nur bis zum letzten
// Zeilenumbruch) und zählt nicht als Importfehler; `zurueckgestellt` meldet den offenen Rest als Zahl (0 oder 1).
// Eine beschädigte, abgeschlossene Zeile (mit Zeilenumbruch) wird dagegen weiterhin mit Datei und Zeilennummer
// als import_fehler gemeldet.
export function readJsonlBerichte(text, datei = 'Eingabe') {
  const zeilen = [], import_fehler = [];
  let zurueckgestellt = 0;
  let roh = String(text);
  if (roh && !roh.endsWith('\n')) {
    const schnitt = roh.lastIndexOf('\n');
    const rest = roh.slice(schnitt + 1);
    roh = roh.slice(0, schnitt + 1);
    if (rest.trim()) zurueckgestellt = 1;
  }
  roh.split('\n').forEach((line, i) => {
    if (!line.trim()) return;
    try { zeilen.push(JSON.parse(line)); }
    catch (e) { import_fehler.push({ datei, grund: `Zeile ${i + 1} kein gültiges JSON (${e?.message ?? e})`, zeile: i + 1 }); }
  });
  return { zeilen, import_fehler, zurueckgestellt };
}

export function failedObservation(engine, endpoint, observedAt, error) {
  return { schema: OBSERVATION_SCHEMA, engine, endpoint, observed_at: observedAt, ok: false, error: String(error ?? 'Abfrage fehlgeschlagen'),
    instance: { id: null, basis: null }, model: {}, slots: null, parallel: null, load_state: null,
    rates: { phase: null, input_tps: null, output_tps: null } };
}

// Inkling: Identitätsantwort des Proxys (/osca/ledger-identity) plus /slots plus die vom Flight Deck berechneten
// Raten (inklingFlow). Instanzkennung ist backend_instance_id; sie wechselt mit Prozess, Startzeit, Modellpfad,
// Kontext und Slotzahl des Backends.
export function fromInkling({ identity, slots, flow, observedAt, endpoint = '127.0.0.1:11435' }) {
  if (identity?.schema !== IDENTITY_SCHEMA || !identity.backend_reported) {
    return failedObservation('inkling', endpoint, observedAt, 'Identität fehlt oder Backend nicht gemeldet');
  }
  const list = Array.isArray(slots) ? slots : null;
  const busy = list?.find(s => s?.is_processing === true) ?? null;
  const written = busy ? count(busy.next_token?.[0]?.n_decoded) : null;
  return {
    schema: OBSERVATION_SCHEMA, engine: 'inkling', endpoint, observed_at: observedAt, ok: true,
    instance: { id: identity.backend_instance_id ?? null, basis: 'backend_instance_id' },
    model: { path: identity.backend_model_path ?? null, name: identity.backend_alias ?? null },
    slots: list ? list.map(s => ({ id: s?.id ?? null, n_ctx: count(s?.n_ctx), processing: s?.is_processing === true })) : null,
    parallel: count(identity.backend_parallel),
    load_state: 'geladen',
    rates: {
      phase: busy ? (written > 0 ? 'writing' : 'reading') : 'idle',
      input_tps: busy ? rate(flow?.prefillTps) : null,
      output_tps: busy ? rate(flow?.tps) : null,
    },
  };
}

// Strata: JSON von /metrics. engine.gen zählt Engine-Prozesse innerhalb eines Serverlaufs und kehrt nach einem
// Serverneustart wieder (siehe Messlücke strata-instanz): Basis strata_gen gilt als wiederverwendbar.
// engine.started ist eine vorgeschlagene, heute nicht gemeldete Startmarke des Serverprozesses (Pis Befund F4).
// Nur mit ihr wird die Kennung eindeutig (gen:<n>@<started>). totals.since wird bewusst nicht benutzt: seine
// Bedeutung (Serverstart oder Zählerbeginn) ist nicht belegt.
const startMarke = engine => (typeof engine?.started === 'string' && engine.started) || (Number.isFinite(engine?.started) ? String(engine.started) : null);

function strataInstance(engine) {
  const gen = count(engine?.gen);
  if (gen === null) return { id: null, basis: null };
  const boot = startMarke(engine);
  return boot ? { id: `gen:${gen}@${boot}`, basis: 'strata_gen_start' } : { id: `gen:${gen}`, basis: 'strata_gen' };
}

export function fromStrataMetrics(body, observedAt, endpoint = '127.0.0.1:18080') {
  const engine = body?.engine, live = body?.live;
  const states = { reading: 'reading', generating: 'writing', idle: 'idle', unloaded: 'idle' };
  if (!engine || !live || !(live.state in states)) return failedObservation('strata', endpoint, observedAt, 'Metrikantwort unbekannt');
  const phase = states[live.state];
  return {
    schema: OBSERVATION_SCHEMA, engine: 'strata', endpoint, observed_at: observedAt, ok: true,
    instance: strataInstance(engine),
    model: { name: typeof engine.model === 'string' && engine.model ? engine.model : null },
    slots: live.state === 'unloaded' ? null : [{ id: 0, n_ctx: count(engine.max_context), processing: phase !== 'idle' }],
    parallel: null,
    load_state: live.state === 'unloaded' ? 'entladen' : 'geladen',
    rates: {
      phase,
      input_tps: phase === 'reading' ? rate(live.prefill_tok_s_mean) : null,
      output_tps: phase === 'writing' ? rate(live.tok_s) : null,
    },
  };
}

// Ollama: /api/ps meldet geladene Modelle mit Digest und (je nach Version) context_length, aber keine
// Instanzkennung. Raten kommen aus dem Serverlog des Flight Deck und werden je Digest übergeben.
export function fromOllamaPs(body, observedAt, ratesByDigest = {}, endpoint = '127.0.0.1:11434') {
  if (!Array.isArray(body?.models)) return [failedObservation('ollama', endpoint, observedAt, 'Antwort ohne models')];
  return body.models.map(m => {
    const digest = typeof m?.digest === 'string' ? (m.digest.startsWith('sha256:') ? m.digest : 'sha256:' + m.digest) : null;
    const r = ratesByDigest[digest] ?? {};
    return {
      schema: OBSERVATION_SCHEMA, engine: 'ollama', endpoint: `${endpoint}#${m?.name ?? digest}`, observed_at: observedAt, ok: true,
      instance: { id: null, basis: null },
      model: { digest, name: m?.name ?? null },
      slots: count(m?.context_length) === null ? null : [{ id: 0, n_ctx: count(m.context_length), processing: false }],
      parallel: null, load_state: 'geladen',
      rates: { phase: r.phase ?? null, input_tps: rate(r.input_tps), output_tps: rate(r.output_tps) },
    };
  });
}

// Strata mit /props: Modellpfad (model_path) und Serverkontext (default_generation_settings.n_ctx). /props nennt
// weder gen noch Startmarke. Es gehört deshalb nur zu derselben Beobachtung, wenn /metrics davor (metrics) und
// danach (metricsAfter) dieselbe Instanz meldet und Alias und Kontext übereinstimmen. Stufen:
//   gesichert            – Kennung mit Startmarke vor und nach /props gleich: Pfad zählt als Modellidentität.
//   runde_stimmig        – nur gen gleich: Werte passen zur Abfragerunde, die Instanz ist aber nicht bestätigt.
//                          Angezeigt, nicht zur Zuordnung benutzt.
//   nicht_zugeordnet     – keine zweite /metrics-Abfrage oder Abweichung: angezeigt mit Grund, nicht benutzt.
export function fromStrata({ metrics, props = null, metricsAfter = null, observedAt, endpoint = '127.0.0.1:18080' }) {
  const obs = fromStrataMetrics(metrics, observedAt, endpoint);
  if (!obs.ok || !props) return { ...obs, props: null };
  const werte = {
    model_path: typeof props.model_path === 'string' && props.model_path ? props.model_path : null,
    n_ctx: count(props.default_generation_settings?.n_ctx),
    model_alias: typeof props.model_alias === 'string' ? props.model_alias : null,
    total_slots: count(props.total_slots),
    build: typeof props.build_info === 'string' ? props.build_info : null,
  };
  const ergebnis = (status, grund) => ({ ...obs, props: { status, grund, ...werte } });
  const e = metrics.engine;
  const abweichung = [];
  if (werte.model_alias !== e.model) abweichung.push(`Alias /props ${werte.model_alias ?? 'fehlt'} ≠ /metrics ${e.model ?? 'fehlt'}`);
  if (werte.n_ctx !== count(e.max_context)) abweichung.push(`n_ctx /props ${werte.n_ctx ?? 'fehlt'} ≠ max_context /metrics ${count(e.max_context) ?? 'fehlt'}`);
  if (!metricsAfter) {
    return ergebnis('nicht_zugeordnet', ['Keine /metrics-Abfrage nach /props: ob dieselbe Instanz geantwortet hat, ist nicht prüfbar', ...abweichung].join(' · '));
  }
  const nach = metricsAfter.engine ?? {};
  const vorId = strataInstance(e), nachId = strataInstance(nach);
  if (!vorId.id || vorId.id !== nachId.id) abweichung.push(`Instanz vor/nach /props verschieden (${vorId.id ?? 'fehlt'} / ${nachId.id ?? 'fehlt'})`);
  if (nach.model !== e.model || count(nach.max_context) !== count(e.max_context)) abweichung.push('Modell oder Kontext vor/nach /props verschieden');
  if (abweichung.length) return ergebnis('nicht_zugeordnet', abweichung.join(' · '));
  if (vorId.basis !== 'strata_gen_start') {
    return ergebnis('runde_stimmig', 'Vor und nach /props dieselbe gen, Alias und Kontext stimmen; gen kann nach Neustart wiederkehren, die Instanz ist nicht bestätigt');
  }
  const out = ergebnis('gesichert', 'Vor und nach /props dieselbe Instanz mit Startmarke, Alias und Kontext stimmen');
  out.model = { ...out.model, path: werte.model_path };
  return out;
}

// Kit-Lauf aus den Laufbelegen des Kits: job.json (Bindung, Schranke) und receipt.json (Vorprüfung, Art, Profil).
// Übernimmt nur Felder, leitet nichts ab. auswahl = gespeicherte Modellwahl mit Laufbezug (rc.61 model_wahl),
// falls übergeben; fehlt sie, bleibt sie offen.
// Auswahl mit Laufbezug: rc.65 schreibt sie in den Lauf (receipt.model_wahl bzw. model_wahl im Bearbeiterbeleg).
// Es werden nur Felder übernommen; nichts wird ergänzt oder gedeutet. `urteil: standard` bedeutet im Kit:
// keine gesonderte Wahl gespeichert – die übrigen Wahlfelder fehlen dann bewusst.
const WAHLFELDER = ['aufgabe', 'urteil', 'gespeichert', 'gruende', 'vorbehalt', 'profil_id', 'freigabe', 'weights_id',
  'runtime_profil', 'gemessener_slotkontext', 'slotkontext_quelle', 'gemessen_am', 'instanz', 'endpoint',
  'ausfuehrungspfad', 'referenz_bedarf'];
export function wahlAusModellwahl(modellwahl) {
  if (!modellwahl || typeof modellwahl !== 'object') return null;
  const out = {};
  for (const feld of WAHLFELDER) if (modellwahl[feld] !== undefined) out[feld] = modellwahl[feld];
  return out;
}

// Spätere Prüfung des Kits (job.json `instance`, vom Supervisor unmittelbar vor dem Start erhoben).
// Übernommen nur bei eindeutigem Bezug zum selben Lauf: job.bind.kit_request_id = receipt.request_id.
function spaeterePruefung(job, receipt) {
  if (!job?.instance) return { werte: null, grund: 'job.json nennt keine spätere Prüfung (job.instance fehlt)' };
  const bind = job?.bind?.kit_request_id ?? null;
  if (!bind || bind !== receipt?.request_id) {
    return { werte: null, grund: 'job.json und receipt.json gehören nachweisbar nicht zum selben Lauf '
      + `(job.bind.kit_request_id ${bind ?? 'fehlt'} ≠ receipt.request_id ${receipt?.request_id ?? 'fehlt'})` };
  }
  const i = job.instance;
  return { werte: { proxy_instance_id: i.proxy_instance_id ?? null, backend_instance_id: i.backend_instance_id ?? null,
    backend_model_path: i.backend_model_path ?? null, slot_context: Number.isSafeInteger(i.slot_context) ? i.slot_context : null,
    gemessen_am: i.gemessen_am ?? i.measured_at ?? null }, grund: 'job.instance, bezogen über job.bind.kit_request_id = receipt.request_id' };
}

// Abweisung im Supervisor: receipt.json trägt `error` und `refusal_reason`, der technische Status bleibt `exited`.
function abweisungAusReceipt(receipt) {
  if (!receipt || (receipt.error === undefined && receipt.refusal_reason === undefined)) return null;
  return { art: receipt.error ?? null, grund: receipt.refusal_reason ?? null,
    technischer_status: receipt.status ?? null, rueckgabecode: receipt.returncode ?? null };
}

export function fromKitRun({ job = null, receipt = null, auswahl = null, auswahlGrund = null, kennzeichnung = KENNZEICHNUNG_BESTEHENDER_WEG, quelle = null }) {
  const f = receipt?.preflight ?? {}, w = f.weights ?? {};
  const val = v => (v === undefined ? null : v);
  return {
    schema: KIT_RUN_SCHEMA,
    kit_request_id: val(receipt?.request_id ?? job?.bind?.kit_request_id),
    kind: val(receipt?.kind),
    profile: val(receipt?.profile),
    receipt_gate_id: val(receipt?.gate_id),
    gate: job?.gate ? { id: val(job.gate.id), reviewer_profile: val(job.gate.reviewer_profile), builder_profile: val(job.gate.builder_profile) } : null,
    bind: job?.bind ? { kit_request_id: val(job.bind.kit_request_id), proxy_instance_id: val(job.bind.proxy_instance_id), backend_instance_id: val(job.bind.backend_instance_id) } : null,
    preflight: receipt?.preflight ? {
      proxy_instance_id: val(f.proxy_instance_id), backend_instance_id: val(f.backend_instance_id),
      backend_model_path: val(f.backend_model_path), endpoint: val(f.endpoint),
      server_context: count(f.server_context), slot_context: count(f.slot_context), slot_context_source: val(f.slot_context_source),
      weights_id: val(w.weights_id), weights_status: val(w.status), weights_fingerprints: val(w.fingerprints),
      weights_hashed_shards: count(w.hashed_shards),
      // Das Kit schreibt in die Dispatch-Vorprüfung bis rc.65 keine Messzeit: sie bleibt unbekannt.
      gemessen_am: val(f.gemessen_am ?? f.measured_at),
    } : null,
    // rc.65: die gespeicherte Wahl steht im Lauf (`receipt.model_wahl`), getrennt von der Vorprüfung.
    auswahl: auswahl ?? wahlAusModellwahl(receipt?.model_wahl),
    auswahl_grund: auswahlGrund ?? (receipt?.model_wahl ? null : 'Der Lauf trägt keine Modellwahl mit Laufbezug'),
    aufgabe: val(receipt?.model_wahl?.aufgabe),
    pruefung_dispatch: receipt?.preflight ? { gemessen_am: val(f.gemessen_am ?? f.measured_at) } : null,
    spaetere_pruefung: spaeterePruefung(job, receipt).werte,
    spaetere_pruefung_grund: spaeterePruefung(job, receipt).grund,
    abweisung: abweisungAusReceipt(receipt),
    kennzeichnung, quelle,
  };
}

// Bearbeiterlauf aus dem dauerhaften Kit-Beleg je Start. Übernimmt Felder und leitet nichts ab:
// `model_wahl` ist die Auswahl, `laufzeit_nachweis` die Laufzeitmessung. Aus einem Modellnamen, einem
// Fingerabdruck oder einer Buildangabe wird keine Instanz- oder Abschlussbestätigung abgeleitet.
export function fromKitBearbeiterlauf({ beleg = null, quelle = null, kennzeichnung = KENNZEICHNUNG_BEARBEITERLAUF }) {
  if (beleg?.schema !== BEARBEITER_LAUF_SCHEMA) return null;
  const n = beleg.laufzeit_nachweis ?? null;
  return {
    schema: KIT_RUN_SCHEMA,
    kit_request_id: beleg.kit_request_id ?? null,
    kind: beleg.vorgang ?? null,
    profile: beleg.profil_id ?? null,
    receipt_gate_id: null,
    gate: null,
    bind: null,
    preflight: null,
    aufgabe: beleg.aufgabe ?? 'bearbeiten',
    rolle_kit: beleg.rolle ?? null,
    anbieter: beleg.anbieter ?? null,
    modell_angabe: beleg.modell ?? null,
    gestartet_am: beleg.gestartet_am ?? null,
    projekt: beleg.projekt ?? null,
    auswahl: wahlAusModellwahl(beleg.model_wahl),
    auswahl_grund: beleg.model_wahl ? null : 'Der Bearbeiterbeleg trägt keine Modellwahl',
    pruefung_dispatch: null,
    spaetere_pruefung: null,
    spaetere_pruefung_grund: 'Der Bearbeiterbeleg nennt keine zweite Prüfung',
    abweisung: null,
    laufzeit_nachweis: n ? {
      gemessen_am: n.gemessen_am ?? null, gemessener_slotkontext: count(n.gemessener_slotkontext),
      slotkontext_quelle: n.slotkontext_quelle ?? null, required_context: count(n.required_context),
      endpoint: n.endpoint ?? null, provider: n.provider ?? null, model: n.model ?? null,
      weights_id: n.weights_id ?? null, freigabe: n.freigabe ?? null, reported_weights: n.reported_weights ?? null,
      reported_build: n.reported_build ?? null, nachweis: n.nachweis ?? null,
      vollstaendige_sha256: n.vollstaendige_sha256 ?? null,
      instanz: n.instanz ? { basis: n.instanz.basis ?? null, fingerprint: n.instanz.fingerprint ?? null } : null,
    } : null,
    zuordnung_kit: { anfrage_kennung: beleg.anfrage_kennung ?? null, zuordnung: beleg.zuordnung ?? null,
      grund: beleg.zuordnung_grund ?? null },
    kennzeichnung, quelle,
  };
}
