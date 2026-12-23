import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

test("operators site.js mounts EmotionBall from emotion-ball (not missing xrk-ball)", async () => {
  const siteJs = await readFile(
    fileURLToPath(new URL("../public/site.js", import.meta.url)),
    "utf8",
  );
  assert.match(siteJs, /BALL_SCRIPT_BASE = "\/presence\/emotion-ball"/);
  assert.match(siteJs, /"rings\.js"/);
  assert.match(siteJs, /"engine\.js"/);
  assert.match(siteJs, /window\.EmotionBall/);
  assert.doesNotMatch(siteJs, /\/presence\/xrk-ball\//);
  assert.doesNotMatch(siteJs, /window\.XrkBall/);
});
