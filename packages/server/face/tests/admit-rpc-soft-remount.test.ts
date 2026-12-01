import { describe, expect, it } from "vitest";
import { createMemorySessionStore, newSession } from "@xrkseek/core-session";
import { createBareFaceRuntime } from "./helpers/bare-runtime.js";

describe("Face admit↔rpc maps across soft remount / wipe", () => {
  it("keeps pendingUserRpc across soft invalidate dispose (model remount)", async () => {
    const store = createMemorySessionStore();
    const session = newSession(store);
    let outcome: "deferred" | "disposed" = "disposed";
    const runtime = createBareFaceRuntime({
      store,
      invalidateAgent: async () => outcome,
    });
    const echo = "rpc_echo_soft";
    runtime.pendingUserRpc.set(session.id, [{ rpc: echo, steer: false }]);
    runtime.costMeterRoutes.set(session.id, {
      provider: "deepseek",
      model: "deepseek-flash",
    });

    outcome = "deferred";
    await runtime.invalidateAgent?.(session.id);
    expect(runtime.pendingUserRpc.get(session.id)).toEqual([
      { rpc: echo, steer: false },
    ]);
    expect(runtime.costMeterRoutes.get(session.id)?.model).toBe("deepseek-flash");

    outcome = "disposed";
    await runtime.invalidateAgent?.(session.id);
    // Soft remount drops agent maps only — echo FIFO + meter stay for stamp.
    expect(runtime.pendingUserRpc.get(session.id)).toEqual([
      { rpc: echo, steer: false },
    ]);
    expect(runtime.costMeterRoutes.get(session.id)?.model).toBe("deepseek-flash");
  });

  it("rememberAdmitRpc indexes Face rpcId and echo requestId for wipe prune", () => {
    const store = createMemorySessionStore();
    const session = newSession(store);
    const runtime = createBareFaceRuntime({ store });
    const admitId = "admit_x";
    const faceRpc = "rpc_face";
    const echoRpc = "rpc_echo_client";
    runtime.rememberAdmitRpc?.(session.id, admitId, echoRpc, faceRpc);

    expect(runtime.admitRpcMap.get(admitId)).toBe(echoRpc);
    expect(runtime.rpcAdmitMap.get(echoRpc)).toBe(admitId);
    expect(runtime.rpcAdmitMap.get(faceRpc)).toBe(admitId);

    store.delete?.(session.id);
    expect(store.has(session.id)).toBe(false);
    runtime.forgetSessionAdmitMaps?.(session.id);
    expect(runtime.admitRpcMap.has(admitId)).toBe(false);
    expect(runtime.rpcAdmitMap.has(echoRpc)).toBe(false);
    expect(runtime.rpcAdmitMap.has(faceRpc)).toBe(false);
  });
});
