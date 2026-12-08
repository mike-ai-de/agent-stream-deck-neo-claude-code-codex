// Minimal types for the accepted rc.67 adapter module (the .mjs file is copied unchanged into dist;
// sha256 identity with the reviewed candidate is asserted in test/flightdeck-identitaet.test.ts).
export declare function readJsonl(text: string, datei?: string, fehlerPool?: Array<ImportFehler> | null): any[];
export declare function readJsonlBerichte(text: string, datei?: string): {
  zeilen: any[]; import_fehler: ImportFehler[]; zurueckgestellt: number;
};
export interface ImportFehler { datei: string; zeile?: number; art?: string; grund: string }
