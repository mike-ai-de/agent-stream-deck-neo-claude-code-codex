// Flight Deck · Datenanbindung der Modellübersicht (Kandidat, Claude Code, 7. Dezember 2026)
//
// Reine Funktion: Eingabebündel `osca-flight-deck-input/1` → Anzeigemodell `osca-flight-deck-models/1`.
// Keine Uhr, kein Netz, kein Dateizugriff: die Zeit kommt als `now` herein. Die Schnittstelle ist in
// ../SCHNITTSTELLE.md beschrieben. Grundregeln:
//   - null heißt „nicht gemessen / unbekannt“, 0 heißt „gemessen: null“. Beide bleiben auf dem ganzen Weg getrennt.
//   - Ein Slotwert ist nur „aktuell“, wenn Instanz, Modell und Frische belegt sind. Sonst erscheint er höchstens
//     getrennt als „zuletzt gemessen“.
//   - Ein Abschluss wird einem Modell nur zugeordnet, wenn die Quelle die Identität dieser einen Anfrage belegt.
//   - Doppelte Zustellung zählt einmal (Schlüssel wie im Token-Ledger). Gleicher Schlüssel mit anderen Werten
//     ist ein Konflikt: gezählt wird die erste Fassung, der Konflikt wird ausgewiesen.

import { nachweisIndex, nachweisFuerZeile, inklingModelOk } from './nachweise.mjs';

export const INPUT_SCHEMA = 'osca-flight-deck-input/1';
export const OUTPUT_SCHEMA = 'osca-flight-deck-models/1';
export const OBSERVATION_SCHEMA = 'osca-engine-observation/1';
export const IDENTITY_SCHEMA = 'osca-inkling-proxy-identity/1';
export const DEFAULT_FRESHNESS_MS = 15000;
export const KIT_RUN_SCHEMA = 'osca-kit-run/1';
// Eigene Eingabe für den Ledger-Stand (Nacharbeit rc.66, Befund B1): die offizielle Summe kommt ausschließlich
// aus diesem Block – nie aus einer Ersatzsumme der übergebenen Journalzeilen. Felder nach dem summary()-
// Ergebnis des Token-Ledgers: abgerufen_am (Abrufzeit), zeitfenster (von/bis des Summenbereichs), quellen,
// summen (bestätigte Summen requests/inNew/inTotal/out), import (status, last_error). Fehlt der Block oder
// sind die Summen nicht bestätigt, weist das Flight Deck die offizielle Summe als nicht verfügbar aus.
export const LEDGER_STAND_SCHEMA = 'osca-token-ledger-summary/1';
export const KENNZEICHNUNG_BESTEHENDER_WEG = 'Nachweis des bestehenden Ausführungswegs';
export const KENNZEICHNUNG_BEARBEITERLAUF = 'Bearbeiterlauf aus dem Kit-Beleg je Start (rc.65)';

// Instanzkennungen, die eine Engine nach einem Serverneustart erneut vergeben kann. Ein Wechsel dieser Kennung
// belegt einen Instanzwechsel; Gleichheit belegt keine Kontinuität (Strata: gen beginnt nach Neustart wieder bei 1).
export const REUSABLE_INSTANCE_BASES = new Set(['strata_gen']);

// Felder, die der Adapter je Kit-Lauf braucht (Abgleich mit Pis Nacharbeit über Codex, siehe ../SCHNITTSTELLE.md).
// quelle: woher der Kit sie heute liefert; fehlt ein Feld, bleibt es „offen“.
// rc.65 liefert die Auswahl im Lauf (Prüfer: receipt.model_wahl; Bearbeiter: model_wahl im Beleg je Start) und
// den Laufzeitnachweis getrennt (Bearbeiter: laufzeit_nachweis). `gilt` sagt, für welche Laufart das Feld erwartet
// wird; offen bleibt, was in diesem Lauf fehlt.
export const KIT_RUN_FIELDS = [
  { feld: 'kit_request_id', teil: 'laufzeit', gilt: 'beide', quelle: 'receipt.request_id = job.bind.kit_request_id; Bearbeiter: kit_request_id im Beleg' },
  { feld: 'kind', teil: 'laufzeit', gilt: 'beide', quelle: 'receipt.kind; Bearbeiter: vorgang im Beleg' },
  { feld: 'profile', teil: 'laufzeit', gilt: 'beide', quelle: 'receipt.profile; Bearbeiter: profil_id im Beleg' },
  { feld: 'gate.id', teil: 'laufzeit', gilt: 'pruefer', quelle: 'job.gate.id = receipt.gate_id' },
  { feld: 'gate.reviewer_profile', teil: 'laufzeit', gilt: 'pruefer', quelle: 'job.gate.reviewer_profile' },
  { feld: 'gate.builder_profile', teil: 'laufzeit', gilt: 'pruefer', quelle: 'job.gate.builder_profile' },
  { feld: 'bind.proxy_instance_id', teil: 'laufzeit', gilt: 'pruefer', quelle: 'job.bind' },
  { feld: 'bind.backend_instance_id', teil: 'laufzeit', gilt: 'pruefer', quelle: 'job.bind' },
  { feld: 'preflight.proxy_instance_id', teil: 'laufzeit', gilt: 'pruefer', quelle: 'receipt.preflight (Prüfung beim Dispatch)' },
  { feld: 'preflight.backend_instance_id', teil: 'laufzeit', gilt: 'pruefer', quelle: 'receipt.preflight (Prüfung beim Dispatch)' },
  { feld: 'preflight.backend_model_path', teil: 'laufzeit', gilt: 'pruefer', quelle: 'receipt.preflight (Prüfung beim Dispatch)' },
  { feld: 'preflight.weights_id', teil: 'laufzeit', gilt: 'pruefer', quelle: 'receipt.preflight.weights.weights_id' },
  { feld: 'preflight.weights_status', teil: 'laufzeit', gilt: 'pruefer', quelle: 'receipt.preflight.weights.status' },
  { feld: 'preflight.slot_context', teil: 'laufzeit', gilt: 'pruefer', quelle: 'receipt.preflight.slot_context' },
  { feld: 'preflight.slot_context_source', teil: 'laufzeit', gilt: 'pruefer', quelle: 'receipt.preflight.slot_context_source' },
  { feld: 'preflight.endpoint', teil: 'laufzeit', gilt: 'pruefer', quelle: 'receipt.preflight.endpoint' },
  { feld: 'preflight.server_context', teil: 'laufzeit', gilt: 'pruefer', quelle: 'receipt.preflight.server_context' },
  { feld: 'pruefung_dispatch.gemessen_am', teil: 'pruefung_dispatch', gilt: 'pruefer', quelle: 'receipt.preflight nennt bis rc.65 keine Messzeit: bleibt unbekannt' },
  { feld: 'spaetere_pruefung.backend_instance_id', teil: 'spaetere_pruefung', gilt: 'pruefer', quelle: 'job.json instance (Prüfung des Supervisors kurz vor dem Start)' },
  { feld: 'spaetere_pruefung.gemessen_am', teil: 'spaetere_pruefung', gilt: 'pruefer', quelle: 'job.json instance nennt keine Messzeit: bleibt unbekannt' },
  { feld: 'auswahl.aufgabe', teil: 'auswahl', gilt: 'beide', quelle: 'rc.65: receipt.model_wahl.aufgabe bzw. model_wahl.aufgabe im Bearbeiterbeleg' },
  { feld: 'auswahl.profil_id', teil: 'auswahl', gilt: 'beide', quelle: 'rc.65: model_wahl.profil_id im Lauf' },
  { feld: 'auswahl.weights_id', teil: 'auswahl', gilt: 'beide', quelle: 'rc.65: model_wahl.weights_id im Lauf (fehlt bei urteil standard)' },
  { feld: 'auswahl.runtime_profil', teil: 'auswahl', gilt: 'beide', quelle: 'rc.65: model_wahl.runtime_profil im Lauf' },
  { feld: 'auswahl.freigabe', teil: 'auswahl', gilt: 'beide', quelle: 'rc.65: model_wahl.freigabe im Lauf' },
  { feld: 'auswahl.urteil', teil: 'auswahl', gilt: 'beide', quelle: 'rc.65: model_wahl.urteil (eligible | standard = keine gesonderte Wahl gespeichert)' },
  { feld: 'auswahl.gespeichert', teil: 'auswahl', gilt: 'beide', quelle: 'rc.65: model_wahl.gespeichert' },
  { feld: 'auswahl.gemessener_slotkontext', teil: 'auswahl', gilt: 'beide', quelle: 'rc.65: model_wahl.gemessener_slotkontext' },
  { feld: 'auswahl.slotkontext_quelle', teil: 'auswahl', gilt: 'beide', quelle: 'rc.65: model_wahl.slotkontext_quelle' },
  { feld: 'auswahl.gemessen_am', teil: 'auswahl', gilt: 'beide', quelle: 'rc.65: model_wahl.gemessen_am (nur bei gespeicherter Wahl)' },
  { feld: 'auswahl.instanz', teil: 'auswahl', gilt: 'beide', quelle: 'rc.65: model_wahl.instanz; beim Bearbeiter ein beschreibender Fingerabdruck, kein Prozessnachweis' },
  { feld: 'laufzeit_nachweis.gemessen_am', teil: 'laufzeit_nachweis', gilt: 'bearbeiter', quelle: 'rc.65: laufzeit_nachweis.gemessen_am im Bearbeiterbeleg' },
  { feld: 'laufzeit_nachweis.gemessener_slotkontext', teil: 'laufzeit_nachweis', gilt: 'bearbeiter', quelle: 'rc.65: laufzeit_nachweis.gemessener_slotkontext' },
  { feld: 'laufzeit_nachweis.slotkontext_quelle', teil: 'laufzeit_nachweis', gilt: 'bearbeiter', quelle: 'rc.65: laufzeit_nachweis.slotkontext_quelle' },
  { feld: 'zuordnung_kit.anfrage_kennung', teil: 'zuordnung_kit', gilt: 'bearbeiter', quelle: 'Strata meldet keine bestätigte Anfragekennung: bleibt null und offen' },
];

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const STRATA_ID = /^[0-9a-f]{12}$/;
const HEX64 = /^[0-9a-f]{64}$/;

// ---------------------------------------------------------------- kleine Helfer
const isCount = n => Number.isSafeInteger(n) && n >= 0;
const isRate = n => typeof n === 'number' && Number.isFinite(n) && n >= 0;
const rateOrNull = n => (isRate(n) ? n : null);          // fehlend, negativ, NaN → unbekannt; 0 bleibt 0
const countOrNull = n => (isCount(n) ? n : null);
const ms = iso => {
  const t = typeof iso === 'number' ? iso : Date.parse(iso);
  return Number.isFinite(t) ? t : null;
};
const norm = p => String(p ?? '').replace(/\\/g, '/').replace(/\/+/g, '/');

function endpointOf(text) {
  const m = /(127\.0\.0\.1|localhost|\[::1\]):(\d{2,5})/.exec(String(text ?? ''));
  return m ? `127.0.0.1:${m[2]}` : null;
}

function engineOfProfile(profile) {
  const text = `${profile.engine ?? ''} ${profile.id ?? ''}`.toLowerCase();
  if (profile.engine_kind) return profile.engine_kind;
  if (text.includes('strata')) return 'strata';
  if (text.includes('ollama')) return 'ollama';
  if (text.includes('inkling') || text.includes('llama-server')) return 'inkling';
  return null;
}

// ---------------------------------------------------------------- Bestand (CORE-Index)
function buildWeights(core) {
  const weights = [];
  for (const model of core?.models ?? []) {
    const aliases = [...new Set((model.profiles ?? []).map(p => p.alias).filter(Boolean))].sort();
    // Ollama führt das Maximum je Manifest. Es gehört zum Gewichtsbestand; widersprechen sich die Manifeste,
    // gilt es als unbekannt („widersprüchlich“), statt einen der Werte zu wählen.
    const perAlias = (model.profiles ?? []).map(p => p.documented_max_context).filter(d => d && isCount(d.value));
    const distinct = new Set(perAlias.map(d => d.value));
    const maxEntry = model.documented_max_context
      ?? (distinct.size > 1 ? { value: null, status: 'widersprüchlich', source: 'Manifeste nennen ' + [...distinct].join(' / ') } : null)
      ?? perAlias[0]
      ?? (model.profiles ?? [])[0]?.documented_max_context
      ?? null;
    weights.push({
      id: model.id,
      engine: model.engine ?? null,
      name: model.name ?? aliases[0] ?? model.id,
      files: (model.files ?? []).map(norm),
      digests: model.weight_digests ?? [],
      aliases,
      storage_complete: typeof model.storage_complete === 'boolean' ? model.storage_complete
        : (model.profiles ?? []).length ? (model.profiles ?? []).every(p => p.storage_complete === true) : null,
      architecture: model.architecture ?? null,
      quantization: model.quantization ?? null,
      parameters_total: model.parameters_total ?? null,
      parameters_active: model.parameters_active ?? null,
      experts: model.experts ?? null,
      documented_max_context: {
        value: countOrNull(maxEntry?.value),
        status: isCount(maxEntry?.value) ? (maxEntry?.status ?? 'belegt')
          : maxEntry?.status === 'widersprüchlich' ? 'widersprüchlich' : 'unbekannt',
        source: maxEntry?.source ?? null,
      },
      profiles: [],
    });
  }
  return weights;
}

// Absoluter oder relativer Pfad → Gewichtsbestand, über die Dateiliste des CORE-Index.
function weightByPath(weights, path) {
  const p = norm(path);
  if (!p) return null;
  const hits = weights.filter(w => w.files.some(f => p === f || p.endsWith('/' + f)));
  return hits.length === 1 ? hits[0] : null;
}

function weightByDigest(weights, digest) {
  const hits = weights.filter(w => w.digests.includes(digest) || w.id === `ollama:${digest}`);
  return hits.length === 1 ? hits[0] : null;
}

// Laufzeitprofil → Gewichtsbestand. Erlaubt sind nur belegte Wege: weights_id über das Gewichtsmanifest
// (Shardpfade) oder ein Ollama-Gewichtsdigest. Namen werden nie verglichen.
function linkProfile(profile, weights, manifests) {
  if (profile.weights_id) {
    const manifest = manifests.find(m => m.weights_id === profile.weights_id);
    if (!manifest) return { weight: null, via: null, reason: 'Kein Gewichtsmanifest für weights_id ' + profile.weights_id.slice(0, 12) + '…' };
    const targets = new Set((manifest.shards ?? []).map(s => weightByPath(weights, s.path)?.id ?? null));
    if (targets.size !== 1 || targets.has(null)) {
      return { weight: null, via: null, reason: 'Shardpfade des Gewichtsmanifests passen nicht eindeutig zu einem CORE-Bestand' };
    }
    const weight = weights.find(w => w.id === [...targets][0]);
    return { weight, via: 'weights_id → Gewichtsmanifest → Shardpfade → CORE-Dateien', reason: null };
  }
  if (profile.ollama_digest) {
    const weight = weightByDigest(weights, profile.ollama_digest);
    return weight ? { weight, via: 'Ollama-Gewichtsdigest', reason: null }
      : { weight: null, via: null, reason: 'Ollama-Digest nicht im CORE-Index' };
  }
  return { weight: null, via: null, reason: 'Profil nennt weder weights_id noch Ollama-Digest' };
}

function clientLimit(profile) {
  const settings = profile.client_settings ?? {};
  const key = Object.keys(settings).find(k => /limit_context|context_length|num_ctx|limit\.context/i.test(k));
  return key ? { label: key, value: countOrNull(settings[key]) } : { label: null, value: null };
}

// ---------------------------------------------------------------- Beobachtungen der Engines
// Beobachtung → Gewichtsbestand, nur über die von der Engine gemeldete Identität dieser Instanz.
function weightOfObservation(obs, weights, profiles) {
  const model = obs.model ?? {};
  if (model.path) {
    const w = weightByPath(weights, model.path);
    const via = obs.props?.status === 'gesichert' ? 'Gewichtspfad der Instanz (/props, derselben Beobachtung gesichert)' : 'Gewichtspfad der Instanz';
    return w ? { weight: w, strength: via } : { weight: null, strength: 'Gewichtspfad nicht im CORE-Index' };
  }
  if (model.digest) {
    const w = weightByDigest(weights, model.digest);
    return w ? { weight: w, strength: 'Gewichtsdigest der Instanz' } : { weight: null, strength: 'Digest nicht im CORE-Index' };
  }
  if (model.name) {
    // Strata meldet nur einen Modellnamen. Er gilt nur, wenn genau ein Profil derselben Engine-Adresse ihn führt.
    const hits = profiles.filter(p => p._endpoint === obs.endpoint && p.model === model.name && p._weight);
    return hits.length === 1 ? { weight: hits[0]._weight, strength: 'Modellname der Engine (über Profil derselben Adresse)' }
      : { weight: null, strength: 'Modellname ohne eindeutiges Profil' };
  }
  return { weight: null, strength: 'Engine meldet keine Modellidentität' };
}

function normalizeObservation(raw) {
  const slots = Array.isArray(raw.slots) ? raw.slots.map(s => ({
    id: s?.id ?? null, n_ctx: countOrNull(s?.n_ctx), processing: s?.processing === true,
  })) : null;
  return {
    engine: raw.engine ?? null,
    endpoint: raw.endpoint ?? null,
    at: ms(raw.observed_at),
    observed_at: raw.observed_at ?? null,
    ok: raw.ok === true,
    instance_id: typeof raw.instance?.id === 'string' && raw.instance.id ? raw.instance.id : null,
    instance_basis: raw.instance?.basis ?? null,
    // Eindeutig nur, wenn die Kennung nicht wiederverwendet werden kann. Sonst belegt nur ein Wechsel etwas.
    instance_unique: typeof raw.instance?.id === 'string' && !!raw.instance.id && !REUSABLE_INSTANCE_BASES.has(raw.instance?.basis),
    model: raw.model ?? {},
    props: raw.props ?? null,
    slots,
    parallel: countOrNull(raw.parallel ?? (slots ? slots.length : null)),
    load_state: raw.load_state ?? null,
    phase: raw.rates?.phase ?? null,
    input_tps: rateOrNull(raw.rates?.input_tps),
    output_tps: rateOrNull(raw.rates?.output_tps),
  };
}

// Stand je Engine-Adresse: letzte Beobachtung, letzte gültige Identität, letzte Slotmessung.
function endpointStates(observations, now, freshnessMs) {
  const byEndpoint = new Map();
  const sorted = observations.map(normalizeObservation).filter(o => o.endpoint && o.at !== null).sort((a, b) => a.at - b.at);
  for (const o of sorted) {
    const st = byEndpoint.get(o.endpoint) ?? { endpoint: o.endpoint, engine: o.engine, latest: null, latestOk: null, lastSlots: null };
    st.latest = o;
    if (o.ok) st.latestOk = o;
    if (o.ok && o.slots && o.slots.some(s => s.n_ctx !== null)) st.lastSlots = o;
    byEndpoint.set(o.endpoint, st);
  }
  for (const st of byEndpoint.values()) {
    st.fresh = st.latest ? now - st.latest.at <= freshnessMs && st.latest.at <= now : false;
  }
  return byEndpoint;
}

// Gehört die letzte Slotmessung zur selben Instanz wie die jüngste Beobachtung? true/false sind belegt,
// null heißt „nicht belegt“: gleiche Kennung, aber wiederverwendbar (z. B. Strata gen nach Serverneustart).
function sameInstance(lastObs, latest) {
  if (!lastObs || !latest) return null;
  if (!lastObs.instance_id || !latest.instance_id) return null;
  if (lastObs.instance_id !== latest.instance_id) return false;
  return lastObs.instance_unique && latest.instance_unique ? true : null;
}

// Live-Kontext eines Profils: drei Bedingungen für „aktuell“ (Instanz, Modell, Frische).
function liveForProfile(profile, st, weights, profiles) {
  const none = { state: 'nicht_beobachtet', label: 'Nicht beobachtet', slot_contexts: null, parallel: null,
    observed_at: null, instance_id: null, instance_confirmed: null, identity: null, props: null, last: null };
  if (!profile._endpoint || !st) return none;
  const latest = st.latest;
  const same = sameInstance(st.lastSlots, latest);
  const last = st.lastSlots ? {
    slot_contexts: st.lastSlots.slots.map(s => s.n_ctx), observed_at: st.lastSlots.observed_at,
    instance_id: st.lastSlots.instance_id, instance_basis: st.lastSlots.instance_basis,
    same_instance: st.lastSlots === latest ? true : same,
    same_instance_label: st.lastSlots === latest ? null
      : same === true ? 'dieselbe Instanz (eindeutige Kennung)'
        : same === false ? 'andere Instanz'
          : 'ob dieselbe Instanz, ist nicht belegt (Kennung kann nach Neustart wiederkehren)',
  } : null;
  if (!latest.ok) {
    return { ...none, state: 'abfrage_ausgefallen', label: 'Abfrage ausgefallen', observed_at: latest.observed_at, last };
  }
  const { weight, strength } = weightOfObservation(latest, weights, profiles);
  const props = latest.props ?? null;
  if (!weight || weight.id !== profile._weight?.id) {
    return { ...none, state: 'andere_identitaet', label: 'Engine meldet ein anderes oder kein belegtes Modell',
      observed_at: latest.observed_at, identity: strength, props, last: null };
  }
  const confirmed = latest.instance_id ? latest.instance_unique : null;
  const base = { ...none, observed_at: latest.observed_at, identity: strength, props, instance_confirmed: confirmed };
  if (latest.load_state === 'entladen') {
    return { ...base, state: 'entladen', label: 'Modell nicht geladen', last };
  }
  if (!latest.instance_id) {
    return { ...base, state: 'instanz_unbelegt', label: 'Instanz nicht belegt · Wert nicht als aktuell geführt', last };
  }
  if (!st.fresh) {
    return { ...base, state: 'veraltet', label: 'Messung älter als das Frischefenster', instance_id: latest.instance_id, last };
  }
  const slotsNow = latest.slots && latest.slots.some(s => s.n_ctx !== null) ? latest : null;
  if (!slotsNow) {
    const state = !last ? 'keine_slotmessung' : same === false ? 'instanz_gewechselt' : same === null ? 'instanz_unbestaetigt' : 'keine_slotmessung';
    const label = {
      keine_slotmessung: 'Slotkontext nicht gemeldet',
      instanz_gewechselt: 'Neue Instanz · Slotkontext noch nicht gemessen',
      instanz_unbestaetigt: 'Slotkontext nicht gemeldet · Kontinuität der Instanz nicht belegt',
    }[state];
    return { ...base, state, label, instance_id: latest.instance_id, parallel: latest.parallel, last };
  }
  // Der Wert stammt aus dieser einen Antwort und ist deshalb aktuell. Ist die Kennung wiederverwendbar, bleibt
  // offen, ob es dieselbe Instanz wie bei früheren Messungen ist; das wird ausgewiesen.
  return { ...base, state: 'aktuell',
    label: confirmed ? 'Aktuell gemessen' : 'Aktuell gemessen · Instanz nicht eindeutig bestätigt (Kennung wiederverwendbar)',
    slot_contexts: slotsNow.slots.map(s => s.n_ctx), parallel: latest.parallel, instance_id: latest.instance_id, last: null };
}

// ---------------------------------------------------------------- Abschlüsse (Ledger-Quellen)
function addTotals(acc, row) {
  acc.requests += 1;
  acc.in_new += row.in_new ?? 0;
  acc.in_total += row.in_total ?? 0;
  if (row.out === null) acc.out_unknown += 1; else acc.out += row.out;
  return acc;
}
const zero = () => ({ requests: 0, in_new: 0, in_total: 0, out: 0, out_unknown: 0 });

// Liest alle Quellen, prüft wie der Ledger, entdoppelt nach Ledger-Schlüssel und ordnet zu.
export function collectCompletions(input, weights, kitIdentities = []) {
  const accepted = new Map();       // key → Datensatz
  const conflicts = [], rejected = [];
  let refusalsIgnored = 0;
  // Identitätsnachweise: Antworten des Proxys (/osca/ledger-identity) und die Vorprüfung schlüssiger Kit-Läufe
  // (receipt.preflight, vom Kit zum Laufbeginn am Proxy erhoben). Beide nennen Instanz und Modellpfad.
  const identities = [
    ...(input.identities ?? []).filter(i => i?.schema === IDENTITY_SCHEMA).map(i => ({ ...i, _quelle: 'proxy' })),
    ...kitIdentities.map(i => ({ ...i, _quelle: 'kit' })),
  ];

  const keep = row => {
    const prev = accepted.get(row.key);
    if (!prev) { accepted.set(row.key, row); return; }
    const same = ['t', 'in_new', 'in_total', 'out'].every(k => prev[k] === row[k]);
    if (!same) conflicts.push({ key: row.key, gezaehlt: pick(prev), verworfen: pick(row) });
  };
  const pick = r => ({ t: r.t, in_new: r.in_new, in_total: r.in_total, out: r.out });
  // Nachweisleser (7.12.2026): Identitätsjournal mit Archiven, nur für neue Zeilen mit instance_status.
  const journalIdx = Array.isArray(input.identity_journal?.fassungen) ? nachweisIndex(input.identity_journal.fassungen) : null;

  for (const r of input.completions?.strata ?? []) {
    if (!STRATA_ID.test(r?.id) || ![r.t, r.inNew, r.inTotal, r.out].every(isCount) || r.inNew > r.inTotal) {
      rejected.push({ source: 'strata', id: r?.id ?? null, grund: 'Zeile entspricht nicht dem Ledger-Format' }); continue;
    }
    keep({ key: `strata:${r.t}:${r.id}`, engine: 'strata', t: r.t, in_new: r.inNew, in_total: r.inTotal, out: r.out,
      weight_id: null, attribution: 'engine', reason: 'Strata-Journal ohne Modell-ID' });
  }

  for (const r of input.completions?.inkling ?? []) {
    if (r?.status === 'refused') { refusalsIgnored += 1; continue; }
    // Modellname zählt nicht als Beleg und nicht als Ausschluss: gültig wie im Ledger (fehlt, null oder begrenzter Name).
    if (!UUID.test(r?.id) || !inklingModelOk(r.model) || ![r.t, r.inNew, r.inTotal, r.out].every(isCount) || r.inNew > r.inTotal) {
      rejected.push({ source: 'inkling', id: r?.id ?? null, grund: 'Zeile entspricht nicht dem Ledger-Format' }); continue;
    }
    const row = { key: `inkling:${r.id}`, engine: 'inkling', t: r.t, in_new: r.inNew, in_total: r.inTotal, out: r.out,
      weight_id: null, attribution: 'engine', reason: null, kit_request_id: r.kit_request_id ?? null,
      proxy_instance_id: r.proxy_instance_id ?? null, backend_instance_id: r.backend_instance_id ?? null };
    if (r.instance_status !== undefined) {
      // Neue Zeile (Proxy mit Identitätsjournal): Modell nur über die eigene identity_ref. Proxy-Antworten und
      // Kit-Vorprüfungen ordnen solche Zeilen nicht zu.
      const n = nachweisFuerZeile(r, journalIdx);
      row.instance_status = r.instance_status;
      if (n.status !== 'aufgeloest') {
        row.nachweis = { status: 'offen', code: n.code };
        row.reason = `Modellzuordnung offen: ${n.grund} (${n.code})`;
      } else {
        row.nachweis = { status: 'aufgeloest', id: n.nachweis.id, ort: n.nachweis.ort, ersetzt: n.nachweis.ersetzt };
        const w = weightByPath(weights, n.nachweis.backend_model_path);
        if (w) Object.assign(row, { weight_id: w.id, attribution: 'modell',
          reason: `identity_ref → Nachweis im ${n.nachweis.ort === 'aktuell' ? 'aktuellen' : 'archivierten'} Identitätsjournal → Gewichtspfad` });
        else row.reason = 'Modellzuordnung offen: Gewichtspfad des Nachweises nicht eindeutig im CORE-Index (gewichtspfad_unbekannt)';
      }
    } else if (!r.backend_instance_id) {
      row.reason = 'Ohne Instanzbindung (Proxy-Weg ohne Kit-Präfix); das Feld model ist ein fester Proxy-Wert';
    } else if (!HEX64.test(r.backend_instance_id)) {
      row.reason = 'Instanzkennung ungültig';
    } else {
      const ids = identities.filter(i => i.backend_instance_id === r.backend_instance_id
        && (!r.proxy_instance_id || i.proxy_instance_id === r.proxy_instance_id));
      const paths = new Set(ids.map(i => norm(i.backend_model_path)).filter(Boolean));
      const quellen = new Set(ids.map(i => i._quelle));
      const nachweis = quellen.size === 2 ? 'Identitätsnachweis und Kit-Vorprüfung' : quellen.has('kit') ? 'Kit-Vorprüfung (receipt)' : 'Identitätsnachweis';
      if (!ids.length) row.reason = 'Instanz belegt, Modell nicht aufgelöst (kein Identitätsnachweis dieser Instanz)';
      else if (ids.some(i => i._blockiert)) row.reason = 'Kit-Lauf dieser Instanz mit widersprüchlichen oder unvollständigen Modellbelegen';
      else if (paths.size !== 1) row.reason = 'Identitätsnachweise dieser Instanz widersprechen sich';
      else {
        const w = weightByPath(weights, [...paths][0]);
        if (w) Object.assign(row, { weight_id: w.id, attribution: 'modell', reason: `Instanzbindung → ${nachweis} → Gewichtspfad` });
        else row.reason = 'Gewichtspfad der Instanz nicht im CORE-Index';
      }
    }
    keep(row);
  }

  // Ollama: Zeilen wie aus dem Ledger-Parser (archive, offset, seq). Gemeinsamer offset mehrerer Zeilen ist die
  // Signatur überlappender Läufe im heutigen Parser; out=0 mit genMs=0 heißt „kein Decode-Timing“, nicht „0 Ausgabe“.
  const ollama = input.completions?.ollama ?? [];
  const perOffset = new Map();
  for (const r of ollama) perOffset.set(`${r?.archive}:${r?.offset}`, (perOffset.get(`${r?.archive}:${r?.offset}`) ?? 0) + 1);
  for (const r of ollama) {
    if (typeof r?.archive !== 'string' || !isCount(r.offset) || !isCount(r.seq) || ![r.t, r.inNew, r.inTotal].every(isCount)) {
      rejected.push({ source: 'ollama', id: null, grund: 'Zeile ohne Archiv, Offset oder Zählwerte' }); continue;
    }
    const noDecode = r.out === 0 && r.genMs === 0;
    const uncertain = perOffset.get(`${r.archive}:${r.offset}`) > 1;
    keep({ key: `${r.archive}:${r.offset}:${r.seq}`, engine: 'ollama', t: r.t, in_new: r.inNew, in_total: r.inTotal,
      out: noDecode ? null : countOrNull(r.out), weight_id: null, attribution: 'engine',
      reason: 'Ollama-Parser ohne Modell-ID und ohne Anfrage-ID', uncertain,
      note: [uncertain ? 'Zuordnung unsicher: mehrere Zeilen am selben HTTP-Abschluss (Überlappung)' : null,
        noDecode ? 'Ausgabe unbekannt: kein Decode-Timing (Abbruch?)' : null].filter(Boolean) });
  }

  return { rows: [...accepted.values()], conflicts, rejected, refusalsIgnored };
}

// ---------------------------------------------------------------- Ledger-Stand (offizielle Summe)
// Die offizielle Abschlusssumme führt der Token-Ledger. Sie kommt ausschließlich aus dem Eingabefeld
// `ledger_stand` (Nacharbeit rc.66, Befund B1). Fehlt der Block, ist sein Schema unbekannt oder nennt er
// keine bestätigten Summen, ist die offizielle Summe nicht verfügbar – die lokal gelesene Zählung der
// Journalzeilen ist kein Ersatz und wird nie als offizielle Summe ausgewiesen.
function normalizeLedgerStand(input) {
  const s = input.ledger_stand;
  // Zeilen, die mit `import` beginnen, vermeidet der Kandidat bewusst: der Offline-Bau (build.mjs) duldet
  // keine import-/export-Zeilen in den eingebetteten Modulen.
  const importLeer = { status: 'unbekannt', last_error: null, letzte_einlese: null };
  const basis = { verfuegbar: false, schema: LEDGER_STAND_SCHEMA, quelle: 'Token-Ledger (osca-token-ledger)',
    abgerufen_am: null, zeitfenster: null, quellen: [], summen: null, import: importLeer };
  if (!s) return { ...basis, grund: 'Kein Ledger-Stand übergeben: die offizielle Summe ist nicht verfügbar. '
    + 'Die eigene Zählung aus den Journalzeilen ersetzt sie nicht.' };
  if (s.schema !== undefined && s.schema !== LEDGER_STAND_SCHEMA)
    return { ...basis, grund: `Ledger-Stand mit unbekanntem Schema ${s.schema}: nicht als offizielle Summe übernommen` };
  const fenster = s.zeitfenster ? { name: s.zeitfenster.name ?? null, von: ms(s.zeitfenster.von), bis: ms(s.zeitfenster.bis) } : null;
  const imp = s.import ?? {};
  const lastError = imp.last_error ?? s.last_error ?? null;
  const summen = s.summen && typeof s.summen === 'object'
    ? { requests: countOrNull(s.summen.requests), in_new: countOrNull(s.summen.inNew), in_total: countOrNull(s.summen.inTotal), out: countOrNull(s.summen.out) }
    : null;
  const stand = {
    verfuegbar: summen !== null && summen.requests !== null,
    schema: LEDGER_STAND_SCHEMA, quelle: s.quelle ?? 'Token-Ledger (osca-token-ledger)',
    abgerufen_am: s.abgerufen_am ?? (ms(s.at) !== null ? new Date(ms(s.at)).toISOString() : null),
    zeitfenster: fenster,
    // rc.67 (N1/N2): Es gibt keine Annahme einer Quelle. `summary()` des Dienstes kennt keine
    // Quellenaufteilung; fehlende oder leere Quellen machen den Vergleich unzulässig (siehe ledgerVergleich).
    quellen: Array.isArray(s.quellen) ? s.quellen : [],
    summen,
  };
  const importBlock = { status: lastError ? 'fehler' : (imp.status ?? 'unbekannt'), last_error: lastError,
    letzte_einlese: imp.letzte_einlese ?? null };
  stand.import = importBlock;
  // Abrufzeit (`abgerufen_am`, aus `at`) und Stand des letzten erfolgreichen Einlaufs (`letzter_einlauf_am`,
  // aus `lastRun`) bleiben getrennt; das Fensterende ist der letzte Einlauf, nie die Abfragezeit.
  stand.letzter_einlauf_am = imp.letzte_einlese ?? null;
  stand.grund = stand.verfuegbar
    ? (lastError ? 'Der Ledger meldet einen Importfehler; die bestätigte Summe ist der Stand seiner Datenbank'
      : 'Der Ledger meldet bestätigte Summen ohne Importfehler')
    : 'Der Ledger-Stand nennt keine bestätigten Summen: die offizielle Summe ist nicht verfügbar';
  return stand;
}

// Vergleich nur bei vergleichbaren Quellen und Zeitfenstern (Abnahme-Vorgabe, rc.67 verschärft nach N1/N2/N4):
//   - fehlende oder leere Quellenangabe im Ledger-Stand -> nicht vergleichbar (keine Annahme einer Quelle);
//   - unbekannte Quelle, kein abgeschlossenes Fenster (Fensterende ist der letzte Einlauf, nie die
//     Abfragezeit), fehlendes oder abweichendes Zeitfenster der übergebenen Zeilen -> nicht vergleichbar;
//   - meldet der Ledger `last_error`, ist die Einlese angehalten und sein wirksames Fenster unbestimmt ->
//     nicht vergleichbar, auch wenn die Summen übereinstimmen (N4). Der Fehler bleibt sichtbar und beide
//     Zahlen werden weiter ausgewiesen (offiziell und lokal gelesen), ohne dass ein Vergleich behauptet wird.
// Nur wenn alle Quellen des Ledger-Standes vollständig und mit identischem Zeitfenster übergeben sind, heißt
// es „stimmt“ oder „abweichend“. Eine Teilmenge (etwa nur Inkling) ist gegen die Gesamtsumme des Dienstes
// nicht abgeglichen.
function ledgerVergleich(stand, rows, input) {
  if (!stand.verfuegbar) return { status: 'nicht bewertet', grund: stand.grund, offiziell: null, gelesen: null };
  const alleQuellen = ['inkling', 'strata', 'ollama'];
  const zaehlung = rows.filter(r => (stand.quellen.length ? stand.quellen : alleQuellen).includes(r.engine))
    .reduce((a, r) => ({ requests: a.requests + 1, in_new: a.in_new + r.in_new,
      in_total: a.in_total + r.in_total, out: a.out + (r.out ?? 0) }), { requests: 0, in_new: 0, in_total: 0, out: 0 });
  const mitZaehlung = r => ({ ...r, offiziell: stand.summen, gelesen: zaehlung });
  if (stand.import.last_error || stand.import.status === 'fehler')
    return mitZaehlung({ status: 'nicht vergleichbar',
      grund: 'Der Ledger meldet einen Importfehler: die Einlese ist angehalten, Teilblöcke können übernommen '
        + 'sein und sein wirksames Zeitfenster ist unbestimmt – ein Zahlenvergleich ist nicht zulässig' });
  if (!stand.quellen.length)
    return mitZaehlung({ status: 'nicht vergleichbar',
      grund: 'Der Ledger-Stand nennt keine Quellen (GET /api/tokens summiert alle Quellen des Dienstes): ohne '
        + 'Quellenangabe oder mit leerer Quellenliste ist kein Vergleich zulässig' });
  const f = stand.zeitfenster;
  if (!f || f.von === null || f.bis === null)
    return mitZaehlung({ status: 'nicht vergleichbar',
      grund: 'Der Ledger-Stand nennt kein abgeschlossenes Zeitfenster (von und bis; Fensterende ist der letzte '
        + 'erfolgreiche Einlauf `lastRun`, nicht die Abfragezeit `at`)' });
  const deklarierte = input.completions?.zeitfenster ?? [];
  const unbekannt = stand.quellen.filter(q => !alleQuellen.includes(q));
  if (unbekannt.length) return mitZaehlung({ status: 'nicht vergleichbar', grund: 'Ledger-Stand nennt unbekannte Quellen: ' + unbekannt.join(', ') });
  for (const quelle of stand.quellen) {
    const d = deklarierte.find(x => x.engine === quelle);
    const von = ms(d?.von), bis = ms(d?.bis);
    if (!d || von === null || bis === null)
      return mitZaehlung({ status: 'nicht vergleichbar',
        grund: `Für die Quelle ${quelle} ist kein eigenes Zeitfenster der übergebenen Zeilen deklariert – die lokale Seite deckt nicht alle Quellen der offiziellen Summe ab` });
    if (von !== f.von || bis !== f.bis)
      return mitZaehlung({ status: 'nicht vergleichbar', grund: `Zeitfenster verschieden (Ledger ${f.von}–${f.bis}, übergebene Zeilen der Quelle ${quelle} ${von}–${bis})` });
  }
  const gelesenRows = rows.filter(r => stand.quellen.includes(r.engine) && r.t >= f.von && r.t <= f.bis);
  const gelesen = gelesenRows.reduce((a, r) => ({ requests: a.requests + 1, in_new: a.in_new + r.in_new,
    in_total: a.in_total + r.in_total, out: a.out + (r.out ?? 0) }), { requests: 0, in_new: 0, in_total: 0, out: 0 });
  const gleich = ['requests', 'in_new', 'in_total', 'out'].every(k => gelesen[k] === stand.summen[k]);
  return {
    status: gleich ? 'stimmt' : 'abweichend', offiziell: stand.summen, gelesen,
    grund: gleich
      ? 'Bestätigte Ledger-Summe und lokal gelesene Zeilen stimmen in Anfragen, Eingabe und Ausgabe überein '
        + '(alle Quellen des Ledger-Standes vollständig und mit identischem Zeitfenster übergeben)'
      : `Bestätigte Ledger-Summe (${stand.summen.requests} Anfragen, Eingabe ${stand.summen.in_total}, Ausgabe ${stand.summen.out}) weicht von den lokal gelesenen Zeilen ab (${gelesen.requests} Anfragen, Eingabe ${gelesen.in_total}, Ausgabe ${gelesen.out})`,
  };
}

function summarizeCompletions(collected, weights) {
  const byModel = new Map(), engineOnly = new Map(), perEngine = new Map();
  for (const row of collected.rows) {
    addTotals(perEngine.get(row.engine) ?? perEngine.set(row.engine, zero()).get(row.engine), row);
    if (row.attribution === 'modell') {
      addTotals(byModel.get(row.weight_id) ?? byModel.set(row.weight_id, zero()).get(row.weight_id), row);
    } else {
      const k = `${row.engine}|${row.reason}`;
      const acc = engineOnly.get(k) ?? engineOnly.set(k, { engine: row.engine, reason: row.reason, uncertain: 0, ...zero() }).get(k);
      addTotals(acc, row);
      if (row.uncertain) acc.uncertain += 1;
    }
  }
  const name = id => weights.find(w => w.id === id)?.name ?? id;
  return {
    by_model: [...byModel].map(([weight_id, t]) => ({ weight_id, name: name(weight_id), ...t })),
    engine_only: [...engineOnly.values()],
    per_engine: Object.fromEntries(perEngine),
    conflicts: collected.conflicts, rejected: collected.rejected, refusals_ignored: collected.refusalsIgnored,
    rows: collected.rows.length,
  };
}

// ---------------------------------------------------------------- Kit-Läufe: Auftrag → Rolle → Modell → Abschlüsse
// Jede Stufe braucht eigene Belege; fehlt einer oder widersprechen sie sich, bleibt die Stufe „offen“.
// Nie als Beleg benutzt: das Feld model in receipt/state/Journal (Katalogkonstante) und gate.builder_identity
// (Konfigurationsangabe des Bearbeiters, kein Laufzeitnachweis).
const offen = grund => ({ status: 'offen', grund });

function kitRunRole(run) {
  // Bearbeiterlauf: der Kit-Beleg je Start nennt die Rolle. Das ist eine Kit-Angabe, kein Instanz- oder
  // Abschlussnachweis – deshalb eigener Status `kit_angabe`, nicht `belegt`.
  if (run.rolle_kit === 'bearbeiten') {
    return { wert: 'bearbeiten', label: 'Bearbeiter (Kit-Angabe)', status: 'kit_angabe',
      grund: 'Bearbeiterbeleg des Kits (Schema osca-kit-bearbeiterlauf/1) nennt rolle bearbeiten; '
        + 'damit ist weder eine Instanz noch ein Abschluss nachgewiesen' };
  }
  const { kind, profile, gate, receipt_gate_id: rg } = run;
  if (!profile || !gate) return { wert: null, ...offen('Profil des Laufs oder Qualitätsschranke (job.gate) fehlt') };
  if (!gate.id || !rg || gate.id !== rg) return { wert: null, ...offen('Schranke in job.json und receipt.json nicht dieselbe') };
  const alsPruefer = gate.reviewer_profile === profile, alsBearbeiter = gate.builder_profile === profile;
  if (alsPruefer && alsBearbeiter) return { wert: null, ...offen('Profil ist zugleich Prüfer und Bearbeiter der Schranke: mehrdeutig') };
  if (alsPruefer && kind === 'local_review') {
    return { wert: 'pruefer', label: 'Prüfer', status: 'belegt', grund: 'receipt.kind local_review und job.gate.reviewer_profile = receipt.profile' };
  }
  if (alsBearbeiter) {
    // Für Bearbeiterläufe gibt es heute keinen Laufzeitbeleg (keine Bindung, kein receipt mit Vorprüfung).
    return { wert: null, ...offen('Bearbeiterrolle ohne Laufzeitbeleg: der Bearbeiterweg trägt heute keine Laufbindung') };
  }
  return { wert: null, ...offen('Art des Laufs und Rolle in der Schranke passen nicht zusammen') };
}

function kitRunInstance(run) {
  if (run.rolle_kit === 'bearbeiten') {
    const n = run.laufzeit_nachweis?.instanz ?? null;
    return { status: 'offen', kit_instanz: n, grund: 'Bearbeiterlauf ohne Proxy- und Backend-Bindung: der Kit-Beleg nennt nur '
      + 'eine Instanzbeschreibung aus /props-Werten' + (n?.basis ? ` (${n.basis})` : '')
      + '. Ein Fingerabdruck daraus ist keine Instanzkennung und belegt keinen Abschluss.' };
  }
  const b = run.bind ?? {}, f = run.preflight ?? {};
  if (!b.kit_request_id || b.kit_request_id !== run.kit_request_id) return offen('Bindung (job.bind) fehlt oder nennt einen anderen Lauf');
  if (!UUID.test(b.proxy_instance_id ?? '') || !HEX64.test(b.backend_instance_id ?? '')) return offen('Instanzkennungen der Bindung fehlen oder sind ungültig');
  if (b.proxy_instance_id !== f.proxy_instance_id || b.backend_instance_id !== f.backend_instance_id) {
    return offen('Bindung und Vorprüfung nennen verschiedene Instanzen');
  }
  return { status: 'belegt', proxy_instance_id: b.proxy_instance_id, backend_instance_id: b.backend_instance_id,
    grund: 'job.bind = receipt.preflight (Proxy- und Backend-Instanz)' };
}

function kitRunModel(run, instanz, weights, manifests, proxyIdentities) {
  if (instanz.status !== 'belegt') return { weight_id: null, ...offen('Instanz nicht belegt') };
  const f = run.preflight ?? {};
  if (!f.backend_model_path) return { weight_id: null, ...offen('Vorprüfung nennt keinen Modellpfad der Instanz') };
  const perPfad = weightByPath(weights, f.backend_model_path);
  if (!perPfad) return { weight_id: null, ...offen('Modellpfad der Instanz nicht eindeutig im CORE-Index') };
  if (!f.weights_id) return { weight_id: null, ...offen('Vorprüfung nennt keine weights_id: zweiter Weg fehlt') };
  const perManifest = linkProfile({ weights_id: f.weights_id }, weights, manifests);
  if (!perManifest.weight) return { weight_id: null, ...offen(perManifest.reason) };
  if (perManifest.weight.id !== perPfad.id) return { weight_id: null, ...offen('weights_id und Modellpfad führen zu verschiedenen Beständen') };
  if (f.weights_status !== 'geprueft') return { weight_id: null, ...offen('Gewichtsprüfung des Kits nicht als geprüft vermerkt') };
  const fremd = proxyIdentities.filter(i => i.backend_instance_id === instanz.backend_instance_id
    && norm(i.backend_model_path) !== norm(f.backend_model_path));
  if (fremd.length) return { weight_id: null, ...offen('Identitätsnachweis des Proxys nennt für diese Instanz einen anderen Modellpfad') };
  const pruefung = f.weights_fingerprints === 'bestaetigt' && f.weights_hashed_shards === 0
    ? 'vom Kit per Fingerabdruck bestätigt (in diesem Lauf nicht neu gehasht)'
    : f.weights_hashed_shards > 0 ? `vom Kit gehasht (${f.weights_hashed_shards} Teile)` : 'vom Kit als geprüft vermerkt';
  return { status: 'belegt', weight_id: perPfad.id, name: perPfad.name, gewichtspruefung: pruefung,
    grund: 'receipt.preflight.backend_model_path → CORE-Datei und weights_id → Gewichtsmanifest → dieselbe CORE-Datei' };
}

// Abweisung im Supervisor: error und refusal_reason entscheiden, nicht der technische Status `exited`.
// Die ablehnende Prüfstufe wird aus den Belegfeldern benannt (Nacharbeit rc.66, Befund B5): ein
// Gewichtsfehler mit vorliegender Vorprüfung (`receipt.preflight.weights`) weist auf die Gewichtsprüfung
// vor dem Start – nicht pauschal auf den Supervisor.
function ablehnendeStufe(run, a) {
  const art = String(a.art ?? '');
  const grund = String(a.grund ?? '');
  const gewicht = /weights?|gewicht/i.test(art) || /Gewichtsmanifest|Gewichte|Fingerabdruck/i.test(grund);
  if (gewicht && run.preflight) {
    return { stufe: 'Gewichtsprüfung vor dem Start (Dispatch-Pfad)',
      beleg: 'receipt.preflight.weights, error/refusal_reason der Quittung',
      grund: 'Der Beleg nennt einen Gewichtsfehler und trägt eine Dispatch-Vorprüfung mit Gewichtsblock; '
        + 'abgewiesen wurde vor dem Start, nicht von der späteren Prüfung in job.json' };
  }
  if (gewicht && !run.preflight) {
    return { stufe: 'Gewichtsprüfung (Stufe nicht belegt)',
      beleg: 'error/refusal_reason der Quittung', grund: 'Gewichtsfehler gemeldet, aber keine Dispatch-Vorprüfung übergeben: '
        + 'welche Prüfstufe abgewiesen hat, ist nicht belegt' };
  }
  return { stufe: 'nicht eindeutig benannt', beleg: 'error/refusal_reason der Quittung',
    grund: 'Der Beleg nennt keine Prüfstufe, die als ablehnend erkennbar wäre' };
}

function kitRunRefusal(run) {
  const a = run.abweisung;
  if (!a) return { status: 'nicht_abgewiesen', grund: 'Beleg nennt keine Abweisung' };
  const stelle = ablehnendeStufe(run, a);
  return { status: 'abgewiesen', art: a.art ?? null, grund: a.grund ?? (a.art ? `Abweisung ohne Klartext (error ${a.art})` : 'Abweisung ohne Grundangabe'),
    stelle, technischer_status: a.technischer_status ?? null, rueckgabecode: a.rueckgabecode ?? null,
    hinweis: 'technischer Status ' + (a.technischer_status ?? 'unbekannt')
      + (a.rueckgabecode === null || a.rueckgabecode === undefined ? '' : ` (Rückgabecode ${a.rueckgabecode})`)
      + '; die Abweisung folgt aus error und refusal_reason' };
}

// Die zwei Prüfungen des Kits bleiben getrennt: Vorprüfung beim Dispatch (receipt.preflight) und die
// spätere Prüfung des Supervisors (job.json instance) – letztere nur bei eindeutigem Laufbezug.
// `status: belegt` sagt nur, dass ein Beleg vorhanden ist. Ob die Prüfung bestanden wurde, steht
// zusätzlich in `urteil` (Nacharbeit rc.66, Befund B5): bei einer dieser Stufe zugeordneten Abweisung
// `nicht_bestanden`, sonst `nicht ausgewiesen` – ein Vorprüfungs-Beleg allein ist kein Bestandsnachweis.
function kitRunPruefungen(run) {
  const abweisung = run.abweisung ? kitRunRefusal(run) : null;
  const stelleAbgewiesen = abweisung?.stelle?.stufe.startsWith('Gewichtsprüfung vor dem Start') === true;
  const dispatch = run.preflight
    ? { status: 'belegt', urteil: stelleAbgewiesen ? 'nicht_bestanden' : 'nicht ausgewiesen',
        grund: 'receipt.preflight: Vorprüfung beim Dispatch (Instanz, Modellpfad, Gewichte). Der Status beschreibt nur, '
          + 'dass ein Beleg vorhanden ist; über Bestehen oder Nichtbestehen entscheidet das urteil',
        backend_instance_id: run.preflight.backend_instance_id ?? null,
        zeitpunkt: run.pruefung_dispatch?.gemessen_am ?? null }
    : { status: 'offen', urteil: null, grund: 'Keine Dispatch-Vorprüfung übergeben', backend_instance_id: null, zeitpunkt: null };
  const spaeter = run.spaetere_pruefung
    ? { status: 'belegt', urteil: 'nicht ausgewiesen', grund: (run.spaetere_pruefung_grund ?? 'job.json instance, eindeutig dem Lauf zugeordnet')
        + '. Der Status beschreibt nur, dass ein Beleg vorhanden ist',
        backend_instance_id: run.spaetere_pruefung.backend_instance_id ?? null,
        backend_model_path: run.spaetere_pruefung.backend_model_path ?? null,
        slot_context: run.spaetere_pruefung.slot_context ?? null,
        zeitpunkt: run.spaetere_pruefung.gemessen_am ?? null }
    : { status: 'offen', urteil: null, grund: run.spaetere_pruefung_grund ?? 'Keine spätere Prüfung übergeben', zeitpunkt: null };
  const verschieden = dispatch.status === 'belegt' && spaeter.status === 'belegt'
    && spaeter.backend_instance_id && run.preflight.backend_instance_id
    && spaeter.backend_instance_id !== run.preflight.backend_instance_id;
  return { dispatch, spaeter,
    vergleich: dispatch.status === 'belegt' && spaeter.status === 'belegt'
      ? (verschieden ? { status: 'abweichend', grund: 'Dispatch-Vorprüfung und spätere Prüfung nennen verschiedene Backend-Instanzen' }
        : { status: 'stimmig', grund: 'beide Prüfungen nennen dieselbe Backend-Instanz; Messzeiten fehlen' })
      : { status: 'nicht vergleichbar', grund: spaeter.status === 'belegt' ? 'Dispatch-Vorprüfung fehlt' : 'spätere Prüfung nicht eindeutig zugeordnet' } };
}

// Laufzeitmessung des Bearbeiterlaufs: Anzeige der gemessenen Werte, keine Instanzbestätigung.
function kitRunLaufzeit(run) {
  const n = run.laufzeit_nachweis;
  if (!n) return { status: 'offen', grund: 'Kein laufzeit_nachweis übergeben', felder: null, fehlend: [] };
  const fehlend = ['gemessen_am', 'gemessener_slotkontext', 'slotkontext_quelle']
    .filter(k => n[k] === null || n[k] === undefined);
  return { status: 'kit_angabe', felder: n, fehlend,
    grund: 'laufzeit_nachweis des Kit-Belegs: vom Kit notierte Messwerte; Strata meldet keinen Prozessstart, '
      + 'daraus folgt keine eindeutige Instanz' };
}

function kitRunCompletions(run, instanz, rows, journalGeliefert) {
  if (run.abweisung) {
    const ablehnend = ablehnendeStufe(run, run.abweisung);
    return { status: 'abgewiesen', grund: `Lauf in der Stufe „${ablehnend.stufe}“ abgewiesen (${run.abweisung.art ?? 'Grund unbekannt'}): `
      + (run.abweisung.grund ?? 'kein Klartext überliefert') + '. Dem Lauf werden keine Abschlüsse und keine Token zugeordnet.',
    requests: null, in_new: null, in_total: null, out: null, out_unknown: null, ids: [], abweichend: [], nicht_pruefbar: [] };
  }
  if (run.rolle_kit === 'bearbeiten') {
    return { status: 'offen', grund: (run.zuordnung_kit?.grund ?? 'Der Abschluss des lokalen Dienstes trägt keine bestätigte '
      + 'Anfragekennung') + ' Der Bearbeiterlauf wird nicht mit einem Abschluss verknüpft.',
    requests: null, in_new: null, in_total: null, out: null, out_unknown: null, ids: [], abweichend: [], nicht_pruefbar: [] };
  }
  if (!journalGeliefert) return { status: 'unbekannt', grund: 'Kein Inkling-Journal übergeben', requests: null, in_new: null, in_total: null, out: null, out_unknown: null, ids: [], abweichend: [], nicht_pruefbar: [] };
  const mine = rows.filter(r => r.engine === 'inkling' && r.kit_request_id === run.kit_request_id);
  const passend = instanz.status === 'belegt'
    ? mine.filter(r => r.backend_instance_id === instanz.backend_instance_id && r.proxy_instance_id === instanz.proxy_instance_id) : [];
  const abweichend = instanz.status === 'belegt'
    ? mine.filter(r => !passend.includes(r)).map(r => ({ id: r.key.slice('inkling:'.length), backend_instance_id: r.backend_instance_id, proxy_instance_id: r.proxy_instance_id }))
    : [];
  const nichtPruefbar = instanz.status === 'belegt' ? [] : mine.map(r => r.key.slice('inkling:'.length));
  if (nichtPruefbar.length) {
    return { status: 'offen', grund: 'Instanz des Laufs nicht belegt: Journalzeilen mit dieser Kit-Kennung nicht prüfbar',
      requests: null, in_new: null, in_total: null, out: null, out_unknown: null, ids: [], abweichend: [], nicht_pruefbar: nichtPruefbar };
  }
  if (abweichend.length) {
    return { status: 'offen', grund: instanz.status === 'belegt'
      ? 'Journalzeilen dieses Laufs nennen eine andere Instanz als die Bindung' : 'Instanz des Laufs nicht belegt',
    requests: null, in_new: null, in_total: null, out: null, out_unknown: null, ids: passend.map(r => r.key.slice(8)), abweichend, nicht_pruefbar: [] };
  }
  const t = passend.reduce(addTotals, zero());
  return { status: passend.length ? 'belegt' : 'keine', grund: passend.length
    ? 'Journalzeilen mit kit_request_id und beiden Instanzkennungen der Bindung (entdoppelt)' : 'Journal übergeben, keine Zeile dieses Laufs',
  ...t, ids: passend.map(r => r.key.slice(8)), abweichend: [], nicht_pruefbar: [] };
}

function kitRunSelection(run) {
  const a = run.auswahl;
  if (!a) return offen(run.auswahl_grund ?? 'Keine gespeicherte Modellwahl mit Laufbezug übergeben');
  // rc.65: `urteil: standard` heißt im Kit „keine gesonderte Wahl gespeichert“. Die Wahlfelder fehlen dann
  // bewusst – sie sind nicht offen, es gibt schlicht keine Wahl zu zeigen.
  if (a.urteil === 'standard' || a.gespeichert === false) {
    return { status: 'keine_wahl', felder: a, fehlend: [], label: 'keine gesonderte Wahl gespeichert',
      grund: (Array.isArray(a.gruende) && a.gruende.length ? a.gruende.join(' · ')
        : 'keine Modellwahl im Projekt gespeichert: Standard wie bisher, keine Auswahl bestätigt') };
  }
  const fehlend = KIT_RUN_FIELDS.filter(f => f.teil === 'auswahl').map(f => f.feld.slice('auswahl.'.length))
    .filter(k => k !== 'gespeichert' && (a[k] === undefined || a[k] === null));
  return { status: fehlend.length ? 'unvollstaendig' : 'belegt', felder: a, fehlend,
    grund: fehlend.length ? 'Gespeicherte Wahl ohne ' + fehlend.join(', ') : 'Gespeicherte Wahl vollständig' };
}

function fieldPresent(run, feld) {
  const [teil, key] = feld.includes('.') ? feld.split('.') : [null, feld];
  const src = teil === null ? run : run[teil];
  return src !== null && src !== undefined && src[key] !== null && src[key] !== undefined;
}

// Für welche Laufart ein Feld erwartet wird (Prüferweg, Bearbeiterweg oder beide).
function giltFuer(run, feld) {
  // Bei `urteil standard` gibt es keine gesonderte Wahl: die Wahlfelder fehlen zu Recht und sind nicht offen.
  if (feld.startsWith('auswahl.') && (run.auswahl?.urteil === 'standard' || run.auswahl?.gespeichert === false)) return false;
  const spec = KIT_RUN_FIELDS.find(f => f.feld === feld);
  const gilt = spec?.gilt ?? 'beide';
  if (gilt === 'beide') return true;
  const aufgabe = run.aufgabe ?? (run.rolle_kit === 'bearbeiten' ? 'bearbeiten' : run.preflight ? 'pruefen' : null);
  if (aufgabe === null) return gilt === 'pruefer';
  return (gilt === 'pruefer') === (aufgabe === 'pruefen');
}

export function collectKitRuns(input, weights, manifests) {
  const runs = (input.kit_runs ?? []).filter(r => r?.schema === KIT_RUN_SCHEMA);
  const proxyIdentities = (input.identities ?? []).filter(i => i?.schema === IDENTITY_SCHEMA);
  // Eingaben, die kein Kit-Lauf sind (fehlendes Schema, ohne Laufkennung), werden nicht stillschweigend
  // weggelassen: sie erscheinen als import_fehler in der Ausgabe.
  const importFehler = [];
  for (const r of input.kit_runs ?? []) {
    if (r?.schema !== KIT_RUN_SCHEMA) {
      importFehler.push({ quelle: r?.quelle ?? null, datei: r?.datei ?? null,
        grund: 'Eingabe ohne Kit-Lauf-Schema ' + KIT_RUN_SCHEMA + (r == null ? ' (leerer Eintrag)' : '') });
    } else if (!r.kit_request_id) {
      importFehler.push({ quelle: r.quelle ?? null, datei: r.datei ?? null,
        grund: 'Kit-Lauf ohne kit_request_id: kein Laufbeleg zugeordnet' });
    }
  }
  const bewertet = runs.filter(r => r?.kit_request_id).map(run => {
    const instanz = UUID.test(run.kit_request_id ?? '') ? kitRunInstance(run) : offen('Kit-Anfragekennung fehlt oder ist ungültig');
    const modell = kitRunModel(run, instanz, weights, manifests, proxyIdentities);
    return { run, rolle: kitRunRole(run), instanz, modell };
  });
  // Schlüssige Läufe liefern ihre Vorprüfung als Identitätsnachweis für die Journalzeilen. Ist die Instanz belegt,
  // das Modell aber nicht, sperrt der Lauf die Zuordnung dieser Instanz (widersprüchliche Belege ordnen nichts zu).
  // Ein abgewiesener Lauf liefert keinen Identitätsnachweis, auch wenn sein Receipt eine Vorprüfung enthält.
  const kitIdentities = bewertet.filter(b => b.instanz.status === 'belegt' && !b.run.abweisung).map(b => ({
    backend_instance_id: b.instanz.backend_instance_id, proxy_instance_id: b.instanz.proxy_instance_id,
    backend_model_path: b.modell.status === 'belegt' ? b.run.preflight.backend_model_path : null,
    _blockiert: b.modell.status !== 'belegt', kit_request_id: b.run.kit_request_id }));
  return { bewertet, kitIdentities, importFehler };
}

function summarizeKitRuns(bewertet, rows, input) {
  const journalGeliefert = Array.isArray(input.completions?.inkling);
  return bewertet.map(({ run, rolle, instanz, modell }) => {
    const abweisung = kitRunRefusal(run);
    const abschluesse = kitRunCompletions(run, instanz, rows, journalGeliefert);
    const pruefungen = kitRunPruefungen(run);
    const laufzeit = kitRunLaufzeit(run);
    const auswahl = kitRunSelection(run);
    const zugeordnet = rolle.status === 'belegt' && modell.status === 'belegt' && abschluesse.status === 'belegt';
    const gründe = [];
    if (abweisung.status === 'abgewiesen') gründe.push('Lauf abgewiesen');
    if (rolle.status !== 'belegt') gründe.push(`Rolle ${rolle.status === 'kit_angabe' ? 'nur als Kit-Angabe' : 'nicht belegt'}`);
    if (modell.status !== 'belegt') gründe.push('Modell nicht belegt');
    if (abschluesse.status !== 'belegt') gründe.push(`Abschlüsse nicht belegt (${abschluesse.grund})`);
    return {
      kit_request_id: run.kit_request_id ?? null,
      kennzeichnung: run.kennzeichnung ?? null,
      quelle: run.quelle ?? null,
      profile: run.profile ?? null,
      aufgabe: run.aufgabe ?? null,
      rolle, instanz, modell, abschluesse, abweisung, pruefungen, laufzeit, auswahl,
      zuordnung: zugeordnet ? { status: 'belegt', weight_id: modell.weight_id, name: modell.name,
        grund: 'Kit-Auftrag → Rolle → belegtes Modell → erfasste Abschlüsse' }
        : offen(gründe.join(' · ') || 'Zuordnung nicht belegt'),
      offene_felder: KIT_RUN_FIELDS.filter(f => giltFuer(run, f.feld) && !fieldPresent(run, f.feld)).map(f => f.feld),
    };
  });
}

// ---------------------------------------------------------------- bekannte Messlücken
export const KNOWN_GAPS = [
  { id: 'strata-modell', engine: 'strata', text: 'Das Strata-Journal enthält keine Modell-ID. Abschlüsse bleiben auf Engine-Ebene.' },
  { id: 'strata-abbruch', engine: 'strata', text: 'Strata schreibt nur abgeschlossene Läufe (Finish stop/length, keine Abbruchmarke). Abgebrochene Läufe erscheinen in Live-Werten, aber ohne Abschlusszeile.' },
  { id: 'strata-instanz', engine: 'strata', text: '/metrics meldet engine.gen (Engine-Prozess innerhalb eines Serverlaufs). Nach einem Serverneustart beginnt gen wieder bei 1. Ein Wechsel von gen belegt einen Instanzwechsel, dieselbe gen belegt keine Kontinuität; der Adapter weist solche Werte als „Instanz nicht eindeutig bestätigt“ aus. Eine Startmarke des Serverprozesses fehlt in /metrics.' },
  { id: 'strata-props', engine: 'strata', text: '/props meldet Modellpfad und n_ctx, aber weder gen noch Startmarke. Diese Werte gelten nur als Teil einer Beobachtung, wenn /metrics davor und danach dieselbe Instanz mit Startmarke meldet; sonst werden sie angezeigt, aber nicht zur Modellzuordnung benutzt.' },
  { id: 'kit-bearbeiter', engine: 'strata', text: 'Bearbeiterläufe (Pi → Strata) tragen keine Laufbindung im Abschluss: weder Anfragekennung noch Instanz gelangen in das Strata-Journal. Der Kit-Beleg je Lauf (rc.65) zeigt Auswahl und Laufzeitmessung, die Zuordnung zu einem Abschluss bleibt offen.' },
  { id: 'inkling-bypass', engine: 'inkling', text: 'Aufrufe direkt am Backend-Port 11436 umgehen den Proxy und damit den Abschlusszähler.' },
  { id: 'inkling-ungebunden', engine: 'inkling', text: 'Aufrufe ohne Kit-Präfix (Flight Deck, Hermes) werden gezählt, tragen aber keine Instanzbindung. Sie bleiben ohne Modellzuordnung.' },
  { id: 'inkling-stream', engine: 'inkling', text: 'Ein Stream, der vor dem Usage-Abschluss abbricht, erzeugt keine Abschlusszeile.' },
  { id: 'ollama-ueberlappung', engine: 'ollama', text: 'Der Ollama-Parser führt einen gemeinsamen Zustand; bei überlappenden Logs hängen mehrere Zeilen am selben HTTP-Abschluss, ein Decode-Zähler kann verloren gehen.' },
  { id: 'ollama-modell', engine: 'ollama', text: 'Ollama-Zeilen tragen weder Modell- noch Anfrage-ID. /api/ps meldet keine Instanzkennung.' },
  { id: 'ollama-decode', engine: 'ollama', text: 'Fehlt das Decode-Timing, speichert der Ledger heute 0. Der Adapter zeigt dafür „unbekannt“.' },
];

// ---------------------------------------------------------------- Hauptfunktion
export function buildView(input, options = {}) {
  if (input?.schema !== INPUT_SCHEMA) throw new Error('Unbekanntes Eingabeschema: ' + input?.schema);
  const now = ms(options.now ?? input.now);
  if (now === null) throw new Error('Zeitpunkt now fehlt');
  const freshnessMs = options.freshnessMs ?? input.freshness_ms ?? DEFAULT_FRESHNESS_MS;
  const weights = buildWeights(input.core_index);
  const manifests = input.weight_manifests ?? [];

  const profiles = (input.profiles ?? []).map(p => {
    const link = linkProfile(p, weights, manifests);
    return { ...p, _weight: link.weight, _link: link, _endpoint: p.endpoint ?? endpointOf(p.engine), _engine: engineOfProfile(p) };
  });

  const states = endpointStates(input.observations ?? [], now, freshnessMs);
  const unlinked = [];

  for (const p of profiles) {
    const view = {
      id: p.id, engine: p._engine, endpoint: p._endpoint, purpose: p.purpose ?? null,
      status: p.status === 'erprobt' ? 'erprobt' : 'unerprobt',
      recommended_context: countOrNull(p.recommended_context_per_request),
      output_reserve: countOrNull(p.output_reserve),
      frame_tokens: countOrNull(p.frame_tokens),
      client_limit: clientLimit(p),
      link: { ok: !!p._weight, via: p._link.via, reason: p._link.reason },
      live: liveForProfile(p, states.get(p._endpoint), weights, profiles),
    };
    if (p._weight) p._weight.profiles.push(view); else unlinked.push(view);
  }

  // Aktive Instanzen: je Engine-Adresse eine Zeile, Raten nur aus frischer, erfolgreicher Beobachtung.
  const active = [];
  for (const st of states.values()) {
    const o = st.latest;
    if (!o.ok) {
      active.push({ endpoint: st.endpoint, engine: st.engine, state: 'abfrage_ausgefallen', label: 'Abfrage ausgefallen',
        weight_id: null, model_label: null, instance_id: null, input_tps: null, output_tps: null, phase: null, observed_at: o.observed_at });
      continue;
    }
    const { weight, strength } = weightOfObservation(o, weights, profiles);
    const busy = o.phase === 'reading' || o.phase === 'writing' || (o.slots ?? []).some(s => s.processing);
    const loaded = o.load_state === 'geladen' || busy;
    if (!loaded) continue;
    active.push({
      endpoint: st.endpoint, engine: st.engine,
      state: st.fresh ? (busy ? 'arbeitet' : 'geladen') : 'veraltet',
      label: st.fresh ? (busy ? 'Arbeitet' : 'Geladen, ohne Auftrag') : 'Messung veraltet',
      weight_id: weight?.id ?? null, model_label: weight?.name ?? null, identity: strength,
      instance_id: o.instance_id, instance_confirmed: o.instance_id ? o.instance_unique : null, props: o.props ?? null, phase: o.phase,
      input_tps: st.fresh ? o.input_tps : null, output_tps: st.fresh ? o.output_tps : null,
      observed_at: o.observed_at,
    });
  }

  const kit = collectKitRuns(input, weights, manifests);
  const collected = collectCompletions(input, weights, kit.kitIdentities);
  const completions = summarizeCompletions(collected, weights);
  completions.by_kit_run = summarizeKitRuns(kit.bewertet, collected.rows, input);
  const importFehler = [...(input.import_fehler ?? []), ...kit.importFehler]
    .map(f => ({ quelle: f.quelle ?? f.datei ?? null, datei: f.datei ?? null, grund: f.grund ?? 'unbekannter Grund',
      zeile: f.zeile ?? null, art: f.art ?? (f.datei ? 'Datei' : 'Eingabe') }));
  // Abgleich (Nacharbeit rc.66, Befunde B2/B3): die Summen der Aufschlüsselung müssen die gezählten Anfragen
  // genau abdecken. Zusätzlich gilt: Bei Importfehlern oder verworfenen Zeilen ist die Aufschlüsselung
  // „unvollstaendig“ – auch dann, wenn die Summen zufällig zusammenpassen. Eine vollständige Deckung der
  // Gesamtsumme belegt keine vollständige Modellzuordnung; dafür steht das eigene Feld `modellzuordnung`.
  const summe = [...completions.by_model, ...completions.engine_only].reduce((n, t) => n + t.requests, 0);
  const grundlagen = { anfragen: completions.rows, summe, import_fehler: importFehler.length, verworfen: completions.rejected.length };
  if (importFehler.length || completions.rejected.length) {
    completions.abgleich = { status: 'unvollstaendig', ...grundlagen,
      grund: `${importFehler.length} Eingabe(n) nicht übernommen, ${completions.rejected.length} Zeile(n) verworfen – `
        + 'die Aufschlüsselung kann nicht vollständig sein, auch wenn die Summen der übergebenen Zeilen zusammenpassen' };
  } else {
    completions.abgleich = summe === completions.rows
      ? { status: 'gedeckt', ...grundlagen, grund: 'Zuordnungen und Engine-Summen decken die gezählten Anfragen (nur die Anzahl; zur Modellzuordnung siehe modellzuordnung)' }
      : { status: 'nicht_gedeckt', ...grundlagen, grund: `Aufschlüsselung (${summe}) weicht von den gezählten Anfragen (${completions.rows}) ab` };
  }
  // Modellzuordnung getrennt führen: eine gedeckte Anzahl oder eine bestätigte, übereinstimmende Gesamtsumme
  // belegt keine vollständige Modellzuordnung. rc.67 (N3): Jeder bekannte Importfehler oder verworfene Zeile
  // macht die Modellaufschlüsselung unvollständig – auch wenn alle lokal lesbaren Zeilen zugeordnet sind.
  const mitModell = completions.by_model.reduce((n, m) => n + m.requests, 0);
  const luecken = importFehler.length || completions.rejected.length;
  completions.modellzuordnung = {
    status: completions.rows > 0 && mitModell === completions.rows && !luecken ? 'vollstaendig' : 'unvollstaendig',
    anfragen: completions.rows, mit_modell: mitModell, ohne_modell: completions.rows - mitModell,
    grund: luecken
      ? `Import unvollständig (${importFehler.length} Eingabe(n) nicht übernommen, ${completions.rejected.length} verworfen): `
        + `auch wenn alle ${mitModell} von ${completions.rows} lokal lesbaren Anfragen zugeordnet sind, fehlt der Rest der Quelle`
      : mitModell === completions.rows
        ? 'Alle gezählten Anfragen sind einem Modell zugeordnet'
        : `${mitModell} von ${completions.rows} Anfragen einem Modell zugeordnet, ${completions.rows - mitModell} ohne Modellzuordnung (`
          + [...new Set(completions.engine_only.map(e => e.reason))].join('; ') + ')',
  };

  // Offizielle Summe: ausschließlich aus dem Eingabefeld ledger_stand (kein Rückgriff auf Journalzeilen).
  const ledgerStand = normalizeLedgerStand(input);
  completions.ledger = { ...ledgerStand, vergleich: ledgerVergleich(ledgerStand, collected.rows, input) };

  return {
    schema: OUTPUT_SCHEMA,
    now: new Date(now).toISOString(),
    freshness_ms: freshnessMs,
    weights: weights.map(({ files, digests, ...w }) => ({ ...w, file_count: files.length })),
    unlinked_profiles: unlinked,
    active,
    completions,
    import_fehler: importFehler,
    gaps: KNOWN_GAPS,
    sources: input.sources ?? [],
  };
}
