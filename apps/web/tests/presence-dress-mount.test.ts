/**
 * Hats/held must seat on a real crown / torso band — not needle tips or eyes.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const BALL = path.join(ROOT, "apps/web/public/presence/emotion-ball");

function loadCanvasBall(): {
  create(canvas: object, opts: Record<string, unknown>): {
    applyPose(pose: Record<string, unknown>): void;
  };
} {
  vm.runInThisContext(readFileSync(path.join(BALL, "rings.js"), "utf8"), {
    filename: "rings.js",
  });
  vm.runInThisContext(readFileSync(path.join(BALL, "canvas-ball.js"), "utf8"), {
    filename: "canvas-ball.js",
  });
  const eb = (globalThis as { EmotionBall?: { createBall?: unknown } }).EmotionBall;
  if (!eb?.createBall) throw new Error("canvas-ball did not register createBall");
  return { create: eb.createBall as never };
}

function pose(yaw: number): Record<string, unknown> {
  const rings = (globalThis as { EB_RINGS: { EXPRESSIONS: number[][][][] } }).EB_RINGS;
  const eye = (ring: number[][]) => ({
    ring,
    open: 1,
    scaleX: 1,
    scaleY: 1,
    x: 0,
    y: 0,
    lookX: 0,
    lookY: 0,
    rotate: 0,
    color: "#111111",
  });
  return {
    body: { yaw, x: 0, y: 0, rotate: 0, scale: 1, color: "#E8A87C", sketch: 0 },
    left: eye(rings.EXPRESSIONS[0]![0]!),
    right: eye(rings.EXPRESSIONS[0]![1]!),
  };
}

function hatYOffKeys(src: string): string[] {
  const i = src.indexOf("HAT_Y_OFF = {");
  const body = src.slice(i, src.indexOf("};", i));
  return [...body.matchAll(/['"]?([a-z-]+)['"]?\s*:/g)].map((m) => m[1]!).sort();
}

describe("presence dress mounts", () => {
  it("keeps SVG and canvas HAT_Y_OFF keys in lockstep", () => {
    const svg = hatYOffKeys(readFileSync(path.join(BALL, "ball.js"), "utf8"));
    const canvas = hatYOffKeys(readFileSync(path.join(BALL, "canvas-ball.js"), "utf8"));
    expect(canvas).toEqual(svg);
    expect(svg).toContain("bucket");
    expect(svg).toContain("beret");
  });

  it("both paths share crown/held seat helpers and fit caps", () => {
    const svg = readFileSync(path.join(BALL, "ball.js"), "utf8");
    const canvas = readFileSync(path.join(BALL, "canvas-ball.js"), "utf8");
    for (const src of [svg, canvas]) {
      expect(src).toMatch(/function crownSeat\(/);
      expect(src).toMatch(/function heldSeat\(/);
      expect(src).toMatch(/HAT_FIT_CAP = 2\.45/);
      expect(src).toMatch(/HELD_FIT_CAP = 2\.15/);
    }
    expect(canvas).not.toMatch(/R\.x \+ 36/);
  });

  it("seats a pointed-shape hat below the tip and above the eyes", () => {
    class HTMLCanvasElement {
      width = 256;
      height = 256;
      translates: Array<{ x: number; y: number }> = [];
      getContext(): object {
        const canvas = this;
        const noop = (): void => {};
        return {
          setTransform: noop,
          clearRect: noop,
          save: noop,
          restore: noop,
          translate(x: number, y: number): void {
            canvas.translates.push({ x, y });
          },
          rotate: noop,
          scale: noop,
          beginPath: noop,
          moveTo: noop,
          lineTo: noop,
          quadraticCurveTo: noop,
          bezierCurveTo: noop,
          closePath: noop,
          fill: noop,
          stroke: noop,
          arc: noop,
          ellipse: noop,
          roundRect: noop,
          createRadialGradient: () => ({ addColorStop: noop }),
          drawImage: noop,
        };
      }
    }
    const g = globalThis as { HTMLCanvasElement?: unknown; ImageBitmap?: unknown };
    const prev = g.HTMLCanvasElement;
    g.HTMLCanvasElement = HTMLCanvasElement;
    try {
      const rings = (globalThis as {
        EB_RINGS?: { SHAPES: Record<string, { ring: number[][] }> };
      }).EB_RINGS;
      /* rings not loaded yet — load via create */
      const { create } = loadCanvasBall();
      const shapes = (globalThis as {
        EB_RINGS: { SHAPES: Record<string, { ring: number[][] }> };
      }).EB_RINGS.SHAPES;

      for (const id of ["teardrop", "drop", "tri", "star", "bolt"] as const) {
        const ring = shapes[id]!.ring;
        let tip = Infinity;
        for (const p of ring) tip = Math.min(tip, p[1]!);
        const canvas = new HTMLCanvasElement();
        const ball = create(canvas, { shape: id, kitHat: "cap", kitHeld: "none" });
        ball.applyPose(pose(0));
        /* First translate after body setup that is near the crown — hat seat. */
        const hat = canvas.translates.find((t) => t.y < tip + 80 && t.y > tip - 5);
        expect(hat, id).toBeTruthy();
        expect(hat!.y, id).toBeGreaterThan(tip + 8);
      }
      void rings;
    } finally {
      g.HTMLCanvasElement = prev;
    }
  });

  it("anchors custom held stickers on the silhouette, not the eye", () => {
    class ImageBitmap {}
    class HTMLCanvasElement {
      width = 256;
      height = 256;
      draws: Array<{ dx: number; dy: number; dw: number; dh: number }> = [];
      getContext(): object {
        const canvas = this;
        const noop = (): void => {};
        return {
          setTransform: noop,
          clearRect: noop,
          save: noop,
          restore: noop,
          translate: noop,
          rotate: noop,
          scale: noop,
          beginPath: noop,
          moveTo: noop,
          lineTo: noop,
          closePath: noop,
          fill: noop,
          stroke: noop,
          arc: noop,
          ellipse: noop,
          roundRect: noop,
          quadraticCurveTo: noop,
          createRadialGradient: () => ({ addColorStop: noop }),
          drawImage(
            _img: unknown,
            a: number,
            b: number,
            c: number,
            d: number,
          ): void {
            canvas.draws.push({ dx: a, dy: b, dw: c, dh: d });
          },
        };
      }
    }
    const g = globalThis as { HTMLCanvasElement?: unknown; ImageBitmap?: unknown };
    const prevCanvas = g.HTMLCanvasElement;
    const prevBitmap = g.ImageBitmap;
    g.HTMLCanvasElement = HTMLCanvasElement;
    g.ImageBitmap = ImageBitmap;
    try {
      const { create } = loadCanvasBall();
      const shapes = (globalThis as {
        EB_RINGS: { SHAPES: Record<string, { ring: number[][]; face: { x: number; y: number } }> };
      }).EB_RINGS.SHAPES;
      const canvas = new HTMLCanvasElement();
      const ball = create(canvas, {
        shape: "blob",
        kitHat: "none",
        kitHeld: "none",
        heldImage: new ImageBitmap(),
      });
      ball.applyPose(pose(0));
      expect(canvas.draws.length).toBeGreaterThanOrEqual(1);
      const held = canvas.draws[canvas.draws.length - 1]!;
      const ring = shapes.blob!.ring;
      let tip = Infinity;
      let bottom = -Infinity;
      for (const p of ring) {
        tip = Math.min(tip, p[1]!);
        bottom = Math.max(bottom, p[1]!);
      }
      const cy = held.dy + held.dh / 2;
      /* Lower torso (~78%), not near the eyes (face mid). */
      expect(cy).toBeGreaterThan(tip + (bottom - tip) * 0.55);
      expect(cy).toBeLessThan(bottom + 20);
    } finally {
      g.HTMLCanvasElement = prevCanvas;
      g.ImageBitmap = prevBitmap;
    }
  });
});
