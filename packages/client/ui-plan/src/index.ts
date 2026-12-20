/**
 * Status / Overview surface plugin, node half. Pure UI plugin: the empty
 * apply exists so the plugin appears in the host cordis.yml / Loader; the
 * browser half ships via exports["./client"], discovered through the
 * package.json xrk.client declaration. Package id `ui-plan` is historical —
 * product `/plan` mode is retired; this package owns Status, Presence, and
 * the details column. Old log folds may still expose a `plan` projection
 * owned by `@xrkseek/xrk-plan-mode` on the host roster.
 */

/** Host plugin body — no host-side behavior for this surface plugin. */
export function apply(): void {}
