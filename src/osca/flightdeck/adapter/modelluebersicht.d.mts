// Minimal types for the accepted rc.67 view builder (file copied unchanged; see the identity test).
export declare const INPUT_SCHEMA: string;
export declare const OUTPUT_SCHEMA: string;
export declare const LEDGER_STAND_SCHEMA: string;
export declare function buildView(input: any, options?: { now?: string | number; freshnessMs?: number }): any;
