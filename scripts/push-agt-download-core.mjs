#!/usr/bin/env node
/**
 * RETIRED: harness-download-Core is no longer pushed to AGT.
 *
 * Desktop update assets ship on GitHub Releases only
 * (exe + blockmap + nightly.yml / latest.yml). Operators packs ship on
 * Pages / GitHub — not AGT harness-download.
 *
 * Phone guest runtime rebuild still uses AGT via xrk-mobile-apk scripts.
 */
import process from "node:process";

console.error(
  "RETIRED: push-agt-download-core is removed.\n" +
    "Do not deploy desktop/operators update APIs on AGT harness-download.\n" +
    "Ship Desktop updates via: gh release upload vN <exe> <blockmap> nightly.yml latest.yml --repo xrkseek/XRK-harness",
);
process.exit(2);
