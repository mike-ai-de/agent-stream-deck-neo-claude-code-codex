// Flight Deck · Nachweisleser für das Inkling-Identitätsjournal (Kandidat, Claude Code, 7. Dezember 2026)
//
// Übernommen aus ledger-identitaetsjournal/gegenpruefung-9a3a910/nachweis-aufloesen.mjs, hier als reine Funktion:
// kein Dateizugriff, damit das Modul auch in der Offline-Datei läuft. Die Journale liest adapter/nachweise-laden.mjs
// (nur Node) und übergibt sie als `identity_journal.fassungen` im Eingabebündel.
//
// Regel: Eine neue Inkling-Zeile (mit instance_status) wird nur dann einem Modell zugeordnet, wenn ihre identity_ref
// auf genau einen inhaltsgleichen Nachweis im aktuellen oder einem archivierten Journal zeigt und dessen Proxy- und
// Backend-Kennung zur Zeile passen. Sonst bleibt die Modellzuordnung offen. Die Zählung ist davon nie betroffen.

export const NACHWEIS_SCHEMA = 'osca-inkling-identity-journal/1';
export const EREIGNIS_SCHEMA = 'osca-inkling-identity-event/1';
export const INSTANZ_BESTAETIGT = 'bestaetigt';
export const INSTANZ_OFFEN = 'offen';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const HEX64 = /^[0-9a-f]{64}$/;

// Klartext der Gründe für die Anzeige; der Code steht in Klammern dahinter.
export const NACHWEIS_GRUENDE = {
  identitaetsjournal_nicht_uebergeben: 'Identitätsjournal nicht übergeben',
  nachweis_nicht_aufloesbar: 'Nachweis weder im aktuellen noch in einem archivierten Identitätsjournal',
  nachweis_widerspruechlich: 'Nachweis mit dieser id in mehreren Fassungen mit unterschiedlichem Inhalt',
  nachweis_passt_nicht_zur_zeile: 'Proxy- oder Backend-Kennung des Nachweises passt nicht zur Zeile',
  nachweis_ohne_modellpfad: 'Nachweis nennt keinen Modellpfad',
  verweis_ungueltig: 'identity_ref, proxy_instance_id oder backend_instance_id der Zeile ungültig',
  instanzstatus_ungueltig: 'instance_status weder bestaetigt noch offen',
};

/** Modellfeld einer Inkling-Zeile wie im Ledger-Kandidaten (inklingModelOk, e5c4acb): fehlt, null oder begrenzter Name. */
const MODELLNAME = /^[A-Za-z0-9][A-Za-z0-9._:@+\/-]{0,199}$/;
export const inklingModelOk = m => m === undefined || m === null || (typeof m === 'string' && MODELLNAME.test(m));

/**
 * Index über alle übergebenen Fassungen: [{ datei, ort: 'aktuell'|'archiv', eintraege: [...], unlesbar }].
 * Nur Einträge mit Nachweisschema und gültiger id zählen; Ereigniszeilen werden nur gezählt.
 */
export function nachweisIndex(fassungen) {
  const index = new Map(); let ereignisse = 0, unlesbar = 0;
  for (const f of fassungen ?? []) {
    unlesbar += Number.isSafeInteger(f?.unlesbar) ? f.unlesbar : 0;
    for (const e of f?.eintraege ?? []) {
      if (e?.schema === EREIGNIS_SCHEMA) { ereignisse += 1; continue; }
      if (e?.schema !== NACHWEIS_SCHEMA || !UUID.test(e.id ?? '')) continue;
      const liste = index.get(e.id) ?? index.set(e.id, []).get(e.id);
      liste.push({ eintrag: e, datei: f.datei ?? null, ort: f.ort === 'aktuell' ? 'aktuell' : 'archiv' });
    }
  }
  return { index, ereignisse, unlesbar, fassungen: (fassungen ?? []).map(f => ({ datei: f?.datei ?? null, ort: f?.ort ?? null })) };
}

/**
 * Nachweis einer neuen Zeile (mit instance_status). Ergebnis:
 *   { status: 'aufgeloest', nachweis: { id, ort, datei, backend_model_path, backend_alias, ersetzt } }
 *   { status: 'offen', code, grund }
 */
export function nachweisFuerZeile(zeile, idx) {
  const offen = code => ({ status: 'offen', code, grund: NACHWEIS_GRUENDE[code] ?? code });
  if (zeile?.instance_status === INSTANZ_OFFEN) {
    const code = typeof zeile.instance_reason === 'string' && zeile.instance_reason ? zeile.instance_reason : 'offen_laut_zeile';
    return { status: 'offen', code, grund: `Proxy meldet die Instanz als offen: ${code}` };
  }
  if (zeile?.instance_status !== INSTANZ_BESTAETIGT) return offen('instanzstatus_ungueltig');
  if (!UUID.test(zeile.identity_ref ?? '') || !UUID.test(zeile.proxy_instance_id ?? '') || !HEX64.test(zeile.backend_instance_id ?? '')) return offen('verweis_ungueltig');
  if (!idx) return offen('identitaetsjournal_nicht_uebergeben');
  const treffer = idx.index.get(zeile.identity_ref) ?? [];
  if (!treffer.length) return offen('nachweis_nicht_aufloesbar');
  // Dieselbe id in mehreren Fassungen (Rotation durch Kopieren und Kürzen) ist zulässig, wenn der Inhalt gleich ist.
  const kern = ({ eintrag: e }) => JSON.stringify([e.proxy_instance_id ?? null, e.backend_instance_id ?? null,
    e.backend_instance_basis ?? null, e.identity?.backend_model_path ?? null]);
  if (new Set(treffer.map(kern)).size !== 1) return offen('nachweis_widerspruechlich');
  const t = treffer.find(x => x.ort === 'aktuell') ?? treffer[0], e = t.eintrag;
  if (e.backend_instance_id !== zeile.backend_instance_id
      || e.proxy_instance_id !== zeile.proxy_instance_id
      || (e.identity?.backend_instance_id && e.identity.backend_instance_id !== e.backend_instance_id)) {
    return offen('nachweis_passt_nicht_zur_zeile');
  }
  if (!e.identity?.backend_model_path) return offen('nachweis_ohne_modellpfad');
  return { status: 'aufgeloest', nachweis: { id: e.id, ort: t.ort, datei: t.datei,
    backend_model_path: e.identity.backend_model_path, backend_alias: e.identity.backend_alias ?? null, ersetzt: e.replaces ?? null } };
}
