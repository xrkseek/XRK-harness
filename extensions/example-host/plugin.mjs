/**
 * Native `kind: host` gold sample — same-origin HTTP before SPA.
 * Does **not** need `@xrkseek/dsh-compat` (that adapter is only for community
 * client.js / Cordis host.mjs shapes).
 *
 * @see docs/plugin-development.md
 * @see docs/plugin-loader.md
 */
export function createPlugin() {
  return {
    id: "example-host",
    kind: "host",
    /**
     * @param {import("@xrkseek/server-loader").HostWireContext} ctx
     */
    createPublicHandler(ctx) {
      return async (req, res) => {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        if (url.pathname !== "/example-host/ping") return false;
        if ((req.method ?? "GET").toUpperCase() !== "GET") {
          res.statusCode = 405;
          res.setHeader("Allow", "GET");
          res.end("Method Not Allowed");
          return true;
        }
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(
          JSON.stringify({
            ok: true,
            plugin: "example-host",
            xrkHome: ctx.xrkHome ?? null,
            workspaceRoot: ctx.workspaceRoot ?? null,
          }),
        );
        return true;
      };
    },
  };
}
