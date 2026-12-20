#!/usr/bin/env node
/**
 * SVG → PNG via @resvg/resvg-js (crisp vector raster for brand masters).
 *
 * Usage:
 *   node brand/tools/render.mjs <in.svg> <sizePx> <out.png>
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { Resvg } = require("@resvg/resvg-js");

const [, , inPath, sizeArg, outPath] = process.argv;
if (!inPath || !sizeArg || !outPath) {
  console.error("usage: node render.mjs <in.svg> <sizePx> <out.png>");
  process.exit(2);
}

const size = Number(sizeArg);
if (!Number.isFinite(size) || size < 16) {
  console.error("sizePx must be >= 16");
  process.exit(2);
}

const svg = readFileSync(resolve(inPath));
const resvg = new Resvg(svg, {
  fitTo: { mode: "width", value: size },
  font: { loadSystemFonts: false },
});
const png = resvg.render().asPng();
const dest = resolve(outPath);
mkdirSync(dirname(dest), { recursive: true });
writeFileSync(dest, png);
console.log(
  JSON.stringify({
    ok: true,
    out: dest,
    bytes: png.length,
    size,
    from: resolve(inPath),
  }),
);
