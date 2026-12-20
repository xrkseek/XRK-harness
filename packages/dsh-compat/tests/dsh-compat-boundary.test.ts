/**
 * Compile-time boundary test: the community adapter stays optional.
 *
 * After 0.9 extract:
 * 1. `@xrkseek/server-http` must not import or re-export `@xrkseek/dsh-compat`.
 * 2. Product code may import the package entry `@xrkseek/dsh-compat`, never
 *    deep paths under `packages/dsh-compat/src`.
 * 3. dsh-compat must not import Face / Host / client / apps.
 * 4. External `@xrkseek/*` imports stay on the extraction whitelist.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const DSH_COMPAT_DIR = join(REPO_ROOT, "packages/dsh-compat/src");
const HTTP_ROOT = join(REPO_ROOT, "packages/server/http/src/index.ts");
const HTTP_PKG = join(REPO_ROOT, "packages/server/http/package.json");
const HOST_PKG = join(REPO_ROOT, "packages/server/host/package.json");

const MAIN_PROJECT_DIRS = [
  join(REPO_ROOT, "packages/client"),
  join(REPO_ROOT, "packages/server/face"),
  join(REPO_ROOT, "packages/server/host"),
  join(REPO_ROOT, "packages/server/http"),
  join(REPO_ROOT, "apps"),
];

const FORBIDDEN_MAIN_PACKAGES = [
  "@xrkseek/server-face",
  "@xrkseek/server-host",
  "@xrkseek/client-",
  "@xrkseek/xrk-client-",
];

const DSH_COMPAT_ALLOWED_EXTERNAL = [
  "@xrkseek/attachment-local",
  "@xrkseek/core-session",
  "@xrkseek/core-tools",
  "@xrkseek/cordis",
  "@xrkseek/exec-web",
  "@xrkseek/im-gateway-contract",
  "@xrkseek/llm",
  "@xrkseek/policy",
  "@xrkseek/protocol",
  "@xrkseek/server-http",
  "@xrkseek/server-http/sidebar",
  "@xrkseek/server-loader",
  "@xrkseek/workspace",
  "@xrkseek/xrk-home-paths",
  "@xrkseek/xrk-tools",
];

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".git",
  ".xrk",
  "out",
  "target",
]);

function walkTs(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const p = join(dir, entry);
    let dirent;
    try {
      dirent = statSync(p);
    } catch {
      continue;
    }
    if (dirent.isDirectory()) {
      walkTs(p, out);
    } else if (p.endsWith(".ts") && !p.endsWith(".d.ts")) {
      out.push(p);
    }
  }
  return out;
}

const importSpecifiers = (file: string): string[] =>
  [...readFileSync(file, "utf8").matchAll(/from\s+["']([^"']+)["']/g)].map(
    (m) => m[1]!,
  );

describe("dsh-compat compile-time boundary", () => {
  it("repo paths resolve (extract layout)", () => {
    expect(statSync(DSH_COMPAT_DIR).isDirectory()).toBe(true);
    expect(statSync(HTTP_ROOT).isFile()).toBe(true);
  });

  it("server-http has no hard dependency on dsh-compat and does not re-export it", () => {
    const pkg = JSON.parse(readFileSync(HTTP_PKG, "utf8")) as {
      dependencies?: Record<string, string>;
    };
    expect(pkg.dependencies?.["@xrkseek/dsh-compat"]).toBeUndefined();
    const rootText = readFileSync(HTTP_ROOT, "utf8");
    expect(rootText).not.toMatch(/dsh-compat/);
    expect(rootText).not.toMatch(/@xrkseek\/dsh-compat/);
  });

  it("Desktop shell-mark header literals stay in sync (http ↔ dsh ↔ desktop)", () => {
    // underlying / desktop must not import each other; keep string copies aligned.
    const httpMark = readFileSync(
      join(REPO_ROOT, "packages/server/http/src/desktop-shell-mark.ts"),
      "utf8",
    );
    const dshMark = readFileSync(
      join(REPO_ROOT, "packages/dsh-compat/src/underlying/mobile-gate-kit.ts"),
      "utf8",
    );
    const desktopFetch = readFileSync(
      join(REPO_ROOT, "apps/desktop/src/host-process.ts"),
      "utf8",
    );
    const extract = (src: string, name: string): string => {
      const m = src.match(
        new RegExp(`export const ${name} = \"([^\"]+)\"`),
      );
      expect(m?.[1], name).toBeTruthy();
      return m![1]!;
    };
    const shellHdr = extract(httpMark, "DESKTOP_SHELL_MARK_HEADER");
    expect(shellHdr).toBe(extract(dshMark, "DESKTOP_SHELL_MARK_HEADER"));
    expect(extract(httpMark, "DESKTOP_SHARE_PROXY_HEADER")).toBe(
      extract(dshMark, "DESKTOP_SHARE_PROXY_HEADER"),
    );
    expect(desktopFetch).toContain(`headers.set("${shellHdr}", "1")`);
  });

  it("server-host has no hard or peer dependency on dsh-compat", () => {
    // Product model: user-optional like better-sidebar — recommend + plugin add.
    // Host resolves via bare import or staged `{pluginsDir}/@xrkseek/dsh-compat`.
    const pkg = JSON.parse(readFileSync(HOST_PKG, "utf8")) as {
      dependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    };
    expect(pkg.dependencies?.["@xrkseek/dsh-compat"]).toBeUndefined();
    expect(pkg.peerDependencies?.["@xrkseek/dsh-compat"]).toBeUndefined();
    expect(pkg.optionalDependencies?.["@xrkseek/dsh-compat"]).toBeUndefined();
  });

  it("main project never imports dsh-compat source internals", () => {
    const crossings: string[] = [];
    for (const root of MAIN_PROJECT_DIRS) {
      if (!statSync(root, { throwIfNoEntry: false })) continue;
      for (const file of walkTs(root)) {
        // Host optional loader intentionally type-imports the package.
        if (file.includes(`${join("server", "host", "src", "dsh-compat-optional")}`)) {
          continue;
        }
        for (const spec of importSpecifiers(file)) {
          if (
            spec.includes("packages/dsh-compat/src") ||
            spec.includes("/dsh-compat/") ||
            spec.startsWith("../dsh-compat/") ||
            spec.startsWith("./dsh-compat/")
          ) {
            crossings.push(`${relative(REPO_ROOT, file)} -> ${spec}`);
          }
        }
      }
    }
    expect(
      crossings,
      "main project must not import dsh-compat source internals",
    ).toEqual([]);
  });

  it("dsh-compat internals never reverse-depend on main-project business packages", () => {
    const crossings: string[] = [];
    for (const file of walkTs(DSH_COMPAT_DIR)) {
      for (const spec of importSpecifiers(file)) {
        if (FORBIDDEN_MAIN_PACKAGES.some((p) => spec.startsWith(p))) {
          crossings.push(`${relative(REPO_ROOT, file)} -> ${spec}`);
        }
      }
    }
    expect(
      crossings,
      "dsh-compat must not import main-project packages",
    ).toEqual([]);
  });

  it("dsh-compat external package surface stays inside the infrastructure whitelist", () => {
    const offenders: string[] = [];
    for (const file of walkTs(DSH_COMPAT_DIR)) {
      for (const spec of importSpecifiers(file)) {
        if (spec.startsWith("@xrkseek/")) {
          if (!DSH_COMPAT_ALLOWED_EXTERNAL.includes(spec)) {
            offenders.push(`${relative(REPO_ROOT, file)} -> ${spec}`);
          }
        }
      }
    }
    expect(
      offenders,
      "every @xrkseek external of dsh-compat must be on the extraction whitelist",
    ).toEqual([]);
  });
});
