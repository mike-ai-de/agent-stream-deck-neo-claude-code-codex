// Copies the accepted rc.67 adapter modules (.mjs, unchanged) from src into dist so the compiled
// TypeScript glue can import them at runtime. Identity by sha256 is asserted in the test suite.
import fs from "node:fs";
import path from "node:path";
const from = "src/osca/flightdeck", to = "dist/src/osca/flightdeck";
let n = 0;
const copy = rel => {
  for (const e of fs.readdirSync(path.join(from, rel), { withFileTypes: true })) {
    const r = rel ? path.posix.join(rel, e.name) : e.name;
    if (e.isDirectory()) copy(r);
    else if (e.name.endsWith(".mjs")) {
      fs.mkdirSync(path.dirname(path.join(to, r)), { recursive: true });
      fs.copyFileSync(path.join(from, r), path.join(to, r)); n++;
    }
  }
};
copy("");
console.log(`flightdeck adapter kopiert (${n} Dateien)`);
