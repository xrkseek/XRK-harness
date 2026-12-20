import { describe, expect, it } from "vitest";
import { createPluginLoader } from "@xrkseek/server-loader";
import {
  DSH_COMPAT_HOST_PLUGIN_ID,
  createDshCompatHostPlugin,
  ensureDshCompatHostPlugin,
} from "../src/create-host-plugin.js";

describe("ensureDshCompatHostPlugin", () => {
  it("registers createDshCompatHostPlugin when absent", async () => {
    const loader = createPluginLoader();
    await ensureDshCompatHostPlugin(loader);
    expect(loader.list().map((p) => p.id)).toContain(DSH_COMPAT_HOST_PLUGIN_ID);
    const host = loader.list().find((p) => p.id === DSH_COMPAT_HOST_PLUGIN_ID);
    expect(host?.kind).toBe("host");
    expect(typeof host?.createPublicHandler).toBe("function");
  });

  it("is idempotent when plugin already registered", async () => {
    const loader = createPluginLoader();
    loader.register(createDshCompatHostPlugin());
    await ensureDshCompatHostPlugin(loader);
    await ensureDshCompatHostPlugin(loader);
    expect(
      loader.list().filter((p) => p.id === DSH_COMPAT_HOST_PLUGIN_ID),
    ).toHaveLength(1);
  });
});
