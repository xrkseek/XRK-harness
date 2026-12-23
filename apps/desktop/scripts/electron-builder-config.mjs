/**
 * electron-builder configuration factory (ADR-0008).
 * Pattern learned from deepseek-harness apps/desktop/scripts/electron-builder-config.mjs:
 * unsigned Windows via env · token signing when credentials present · publish never at build · feed URL separate.
 */
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";

const APP_ROOT = fileURLToPath(new URL("..", import.meta.url));
const requireFromApp = createRequire(join(APP_ROOT, "package.json"));

/**
 * electron-builder FileSet strips `node_modules` from extraResources, so the
 * vendored npm prepared under `runtime/node` never reaches the installed app
 * unless we re-copy it here (same discipline as host-bundle afterPack).
 *
 * @param {string} preparedNodeRoot - `.desktop-build/.../runtime/node` (has npm)
 * @param {string} packagedNodeRoot - `resources/runtime/node` in the app out dir
 */
export function copyDesktopRuntimeNpm(preparedNodeRoot, packagedNodeRoot) {
  const npmSrc = join(preparedNodeRoot, "node_modules", "npm");
  const npmCli = join(npmSrc, "bin", "npm-cli.js");
  if (!existsSync(npmCli)) {
    throw new Error(
      `xrk desktop afterPack: vendored npm missing at ${npmCli} ` +
        `(run pnpm --filter @xrkseek/harness-desktop prepare:runtime)`,
    );
  }
  mkdirSync(packagedNodeRoot, { recursive: true });
  const npmDest = join(packagedNodeRoot, "node_modules", "npm");
  rmSync(npmDest, { recursive: true, force: true });
  mkdirSync(join(packagedNodeRoot, "node_modules"), { recursive: true });
  cpSync(npmSrc, npmDest, { recursive: true });
  for (const name of ["npm.cmd", "npx.cmd", "npm", "npx"]) {
    const shim = join(preparedNodeRoot, name);
    if (existsSync(shim)) {
      cpSync(shim, join(packagedNodeRoot, name));
    }
  }
  if (!existsSync(join(npmDest, "bin", "npm-cli.js"))) {
    throw new Error(
      `xrk desktop afterPack: npm-cli.js missing after copy (${npmDest})`,
    );
  }
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {NodeJS.Platform} hostPlatform
 * @param {string} hostArch
 */
export function createElectronBuilderConfig(
  env = process.env,
  hostPlatform = process.platform,
  hostArch = process.arch,
) {
  const {
    isDesktopUnsignedRequested,
    resolveDesktopMacOSSigningEnvironment,
    resolveDesktopWindowsSigningEnvironment,
  } = requireFromApp("./dist/desktop-signing-environment.js");
  const {
    assertDesktopUpdateOriginAllowed,
    isDesktopUnsignedUpdateRequested,
  } = requireFromApp("./dist/desktop-auto-update-environment.js");
  const {
    assertDesktopWindowsSigningReady,
    createDesktopWindowsTokenSigner,
    resolveDesktopWindowsUpdatePublisher,
  } = requireFromApp("./dist/windows-sign.js");

  const targetPlatform = env.XRK_DESKTOP_TARGET_PLATFORM ?? hostPlatform;
  const targetArch = env.XRK_DESKTOP_TARGET_ARCH ?? hostArch;
  const explicit = env.XRK_DESKTOP_TARGET?.trim();
  const targetName =
    explicit ||
    (targetPlatform === "win32" || targetPlatform === "win"
      ? `win-${targetArch}`
      : targetPlatform === "darwin" || targetPlatform === "mac"
        ? `mac-${targetArch}`
        : `${targetPlatform}-${targetArch}`);

  if (
    targetName !== "win-x64" &&
    targetName !== "mac-arm64" &&
    targetName !== "mac-x64"
  ) {
    throw new Error(
      `xrk desktop: electron-builder release targets are win-x64 | mac-arm64 | mac-x64 (got ${targetName})`,
    );
  }

  const unsigned = isDesktopUnsignedRequested(env);
  if (unsigned && targetName !== "win-x64") {
    throw new Error("xrk desktop: unsigned packaging is Windows-only");
  }

  const packagesWindows = targetName.startsWith("win-");
  const packagesMacOS = targetName.startsWith("mac-");

  const windowsSigning = packagesWindows && !unsigned
    ? resolveDesktopWindowsSigningEnvironment(env)
    : undefined;
  /** @type {((configuration: { path: string, hash: string, isNest: boolean }) => Promise<void>) | undefined} */
  let windowsSigner;
  /** @type {string | undefined} */
  let windowsPublisher;
  if (windowsSigning !== undefined) {
    assertDesktopWindowsSigningReady(windowsSigning);
    windowsSigner = createDesktopWindowsTokenSigner(windowsSigning);
    windowsPublisher = resolveDesktopWindowsUpdatePublisher(
      windowsSigning.certificateFile,
    );
  }

  const macOSSigning = packagesMacOS
    ? resolveDesktopMacOSSigningEnvironment(env)
    : undefined;

  const buildRoot = join(APP_ROOT, ".desktop-build", "targets", targetName);
  const unsignedLeaf = env.XRK_DESKTOP_UNSIGNED_ARTIFACTS_DIR?.trim();
  const artifacts = unsigned
    ? join(
        buildRoot,
        unsignedLeaf && /^[A-Za-z0-9._-]+$/.test(unsignedLeaf)
          ? unsignedLeaf
          : "unsigned-artifacts",
      )
    : join(buildRoot, "artifacts");
  mkdirSync(artifacts, { recursive: true });

  const updateOrigin =
    (env.XRK_DESKTOP_AUTO_UPDATE_ENV?.trim() || "test") === "production"
      ? env.XRK_DESKTOP_UPDATE_ORIGIN?.trim()
      : env.XRK_DESKTOP_UPDATE_TEST_ORIGIN?.trim();
  // Product default: GitHub Releases (phone-aligned). Optional UPDATE_*_ORIGIN
  // still embeds a generic feed for local/dev mirrors. Unsigned omits feed unless
  // XRK_DESKTOP_UNSIGNED_UPDATE=1. Retired AGT harness-download origins are refused.
  if (updateOrigin && updateOrigin.length > 0) {
    assertDesktopUpdateOriginAllowed(updateOrigin);
  }
  const embedUpdateFeed =
    !unsigned || isDesktopUnsignedUpdateRequested(env);
  const genericUpdateUrl =
    embedUpdateFeed && updateOrigin && updateOrigin.length > 0
      ? `${updateOrigin.replace(/\/+$/u, "")}/desktop/${targetName}`
      : undefined;
  const useGithubFeed = embedUpdateFeed && !genericUpdateUrl;

  const webRoot =
    env.XRK_DESKTOP_WEB_ROOT?.trim() ||
    join(APP_ROOT, "..", "web", "dist");
  const hostBundle = join(buildRoot, "host-bundle");

  // Brand plate: apps/web/public/logo-plate.png → apps/desktop/build/icon.{png,ico}
  const buildResources = join(APP_ROOT, "build");
  const iconPng = join(buildResources, "icon.png");
  const iconIco = join(buildResources, "icon.ico");

  // Prefer a local Electron dist when GitHub release downloads are unreachable.
  const localElectronDist = join(APP_ROOT, "node_modules", "electron", "dist");
  const localElectronMarker = join(
    localElectronDist,
    hostPlatform === "win32" ? "electron.exe" : "Electron",
  );
  const electronDist =
    env.XRK_DESKTOP_ELECTRON_DIST?.trim() ||
    (existsSync(localElectronMarker) ? localElectronDist : undefined);

  return {
    // Must match DESKTOP_BUILDER_CONFIG.appId (package-targets.ts).
    appId: "com.xrkseek.XRKHarness",
    productName: "XRK Harness",
    // FileDescription / shortcut hover ← package.json description (product voice only).
    // Unsigned builds carry a suffix so a shared file can never pass for a release artifact.
    artifactName: `xrk-harness-\${version}-\${os}-\${arch}${unsigned ? "-unsigned" : ""}.\${ext}`,
    directories: { output: artifacts, buildResources },
    ...(electronDist ? { electronDist } : {}),
    // Default icon source; win/nsis override with icon.ico below.
    icon: iconPng,
    asar: true,
    // Brand icons stay in asar (`build/icon.*`) like git-repository-manager
    // `assets/icon.ico` — BrowserWindow.icon accepts the asar path string.
    // electron / electron-builder are pack-time only (devDependencies). Never
    // nest another Electron runtime under app.asar.unpacked (0.7.5 bloat ~+110MB).
    files: [
      "dist/**/*",
      "package.json",
      "build/icon.png",
      "build/icon.ico",
      "!node_modules/electron/**",
      "!node_modules/electron-builder/**",
      "!node_modules/@electron/**",
      "!node_modules/app-builder-bin/**",
      "!node_modules/app-builder-lib/**",
    ],
    extraResources: [
      {
        from: join(buildRoot, "runtime"),
        to: "runtime",
        filter: ["**/*"],
      },
      {
        from: webRoot,
        to: "web",
        filter: ["**/*"],
      },
      // Brand icons ship in asar via `files` (`build/icon.*`); no second copy
      // under resources/icons (BrowserWindow.icon accepts the asar path string).
    ],
    afterPack: async (context) => {
      const resourcesDir = context.packager.getResourcesDir(context.appOutDir);
      // Host must live outside asar (Host Node cannot read asar). electron-builder's
      // FileSet always excludes `node_modules` from extraResources, so copy here.
      // prepare-host-bundle uses hoisted linker (real dirs, no SYMLINKD).
      if (!existsSync(join(hostBundle, "dist", "index.js"))) {
        throw new Error(
          `xrk desktop afterPack: missing host-bundle at ${hostBundle} ` +
            `(run pnpm --filter @xrkseek/harness-desktop prepare:host-bundle)`,
        );
      }
      const hostDest = join(resourcesDir, "host");
      rmSync(hostDest, { recursive: true, force: true });
      cpSync(hostBundle, hostDest, { recursive: true });
      const hostMarker = join(
        hostDest,
        "node_modules",
        "@xrkseek",
        "server-host",
        "package.json",
      );
      if (!existsSync(hostMarker)) {
        throw new Error(
          `xrk desktop afterPack: Host deps missing after copy (${hostMarker})`,
        );
      }
      const harnessCliBin = join(
        hostDest,
        "node_modules",
        "@xrkseek",
        "harness-cli",
        "dist",
        "bin.js",
      );
      if (!existsSync(harnessCliBin)) {
        throw new Error(
          `xrk desktop afterPack: harness-cli missing after copy (${harnessCliBin}); ` +
            "Settings plugin install/update/remove needs XRK_HARNESS_BIN",
        );
      }
      // Vendored npm next to Host Node (Settings `plugin add` → npm pack).
      // extraResources already copied runtime/node.exe but dropped node_modules.
      copyDesktopRuntimeNpm(
        join(buildRoot, "runtime", "node"),
        join(resourcesDir, "runtime", "node"),
      );
      // 内置 LLM 车道：只拷插件。OpenCode 需要本机 Bun（用户自装）；无 Bun 时
      // 静默跳过 OpenCode，Kilo 仍可直连。Host cwd=resources/host。
      const sunflowerSrc = join(
        APP_ROOT,
        "..",
        "..",
        "extensions",
        "xrk-sunflower-free",
      );
      if (existsSync(join(sunflowerSrc, "xrk.plugin.json"))) {
        const sunflowerDest = join(hostDest, "extensions", "xrk-sunflower-free");
        rmSync(sunflowerDest, { recursive: true, force: true });
        cpSync(sunflowerSrc, sunflowerDest, { recursive: true });
        // Never ship a maintainer-local `pnpm vendor:bun` binary.
        rmSync(join(sunflowerDest, "vendor"), { recursive: true, force: true });
      }
      if (!useGithubFeed && !genericUpdateUrl) return;
      const yml = useGithubFeed
        ? [
            "provider: github",
            "owner: xrkseek",
            "repo: XRK-harness",
            "channel: nightly",
            "updaterCacheDirName: xrk-harness-updater",
            "",
          ].join("\n")
        : [
            "provider: generic",
            `url: ${genericUpdateUrl}`,
            "channel: nightly",
            "updaterCacheDirName: xrk-harness-updater",
            "",
          ].join("\n");
      writeFileSync(join(resourcesDir, "app-update.yml"), yml, "utf8");
      if (unsigned) {
        writeFileSync(
          join(resourcesDir, "unsigned-update.json"),
          `${JSON.stringify({ verifyUpdateCodeSignature: false })}\n`,
          "utf8",
        );
      }
    },
    mac: {
      category: "public.app-category.developer-tools",
      icon: iconPng,
      hardenedRuntime: true,
      identity: macOSSigning?.signingIdentity ?? null,
      forceCodeSigning: Boolean(macOSSigning?.signingIdentity),
      notarize: Boolean(
        macOSSigning &&
          macOSSigning.appleId &&
          macOSSigning.appleIdPassword &&
          macOSSigning.teamId,
      ),
      target: ["dmg", "zip"],
    },
    win: {
      icon: iconIco,
      forceCodeSigning: windowsSigner !== undefined,
      // Keep rcedit (icon + version metadata). Unsigned skips Authenticode only.
      signAndEditExecutable: true,
      signExecutable: windowsSigner !== undefined,
      target: ["nsis"],
      ...(windowsSigner !== undefined
        ? {
            signtoolOptions: {
              sign: windowsSigner,
              publisherName: windowsPublisher,
              signingHashAlgorithms: ["sha256"],
            },
          }
        : {}),
    },
    nsis: {
      oneClick: false,
      allowToChangeInstallationDirectory: true,
      differentialPackage: true,
      installerLanguages: ["en_US", "zh_CN"],
      installerIcon: iconIco,
      uninstallerIcon: iconIco,
      installerHeaderIcon: iconIco,
    },
    detectUpdateChannel: false,
    // Product updates read app-update.yml (GitHub SoT); builder publish is only
    // for optional local generic mirrors via UPDATE_*_ORIGIN.
    publish: genericUpdateUrl
      ? [{ provider: "generic", url: genericUpdateUrl, channel: "nightly" }]
      : null,
  };
}
