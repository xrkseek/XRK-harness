# @xrkseek/dsh-compat

> **读者**：维护者 · 需要加载社区 Host 包的集成者

可选 **Host 适配器**（`kind: host`）的**本仓维护者入口**。Host **不会**自动扫本目录；产品路径是 `plugin add @xrkseek/dsh-compat`。实现在 `@xrkseek/dsh-compat`。

写 XRK 插件请走 **XRK Plug**（[`@xrkseek/plug`](../../packages/plug/)）与 [client-plugin-development](../../docs/client-plugin-development.md)，不要把本包当作者模板。

```bash
# 维护者：从本仓路径装到 pluginsDir
xrkh plugin add ./extensions/dsh-compat
# 用户：npm 包
xrkh plugin add @xrkseek/dsh-compat
```

规格：`packages/dsh-compat/README.md` · [community-plugins.md](../../docs/community-plugins.md)。

---

# @xrkseek/dsh-compat

> **Audience**: Maintainers · Integrators who load community Host packages

Maintainer-only entry for the optional **Host adapter** (`kind: host`). Product Hosts do **not** auto-load this folder; users install `@xrkseek/dsh-compat` via plugin add. Implementation lives in the npm package.

To author XRK plugins, use **XRK Plug** ([`@xrkseek/plug`](../../packages/plug/)) and [client-plugin-development](../../docs/client-plugin-development.md) — not this package as a template.

```bash
xrkh plugin add ./extensions/dsh-compat
# or
xrkh plugin add @xrkseek/dsh-compat
```

Spec: `packages/dsh-compat/README.md` · [community-plugins.md](../../docs/community-plugins.md).
