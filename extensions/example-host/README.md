# example-host

> **读者**：插件作者（XRK Plug · 进程金样）

原生 **`kind: host`** 金样：在 SPA 之前挂同源路由 `GET /example-host/ping`。

**不需要** `@xrkseek/dsh-compat`。兼容器只服务社区 `client.js` / Cordis `host.mjs`；自研 HTTP 请用本路径。

```text
xrk.plugin.json
plugin.mjs
```

```bash
xrkh plugin add ./extensions/example-host
# 然后：
curl -s http://127.0.0.1:17890/example-host/ping
```

教科书：[docs/plugin-development.md](../../docs/plugin-development.md) · [docs/plugin-loader.md](../../docs/plugin-loader.md) · [docs/open-platform.md](../../docs/open-platform.md)。

---

# example-host

> **Audience**: Plugin authors (XRK Plug · process gold sample)

Native **`kind: host`** sample: claims same-origin `GET /example-host/ping` before the SPA.

**Does not** need `@xrkseek/dsh-compat`. That adapter is for community `client.js` / Cordis `host.mjs` only — first-party HTTP uses this path.

```bash
xrkh plugin add ./extensions/example-host
curl -s http://127.0.0.1:17890/example-host/ping
```

Textbooks: [docs/plugin-development.md](../../docs/plugin-development.md) · [docs/plugin-loader.md](../../docs/plugin-loader.md) · [docs/open-platform.md](../../docs/open-platform.md).
