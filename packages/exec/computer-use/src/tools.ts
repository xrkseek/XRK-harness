import type { ToolDefinition, ToolResultContent } from "@xrkseek/core-tools";
import {
  COMPUTER_USE_ACTIONS,
  COMPUTER_USE_READ_ACTIONS,
  computerUseActionsForDelivery,
} from "./actions.js";
import {
  COMPUTER_USE_PROMPT_TEXT,
  formatActResult,
  formatCaptureEnvelope,
  formatWindowsList,
} from "./format.js";
import {
  ComputerUseError,
  isComputerUseError,
  type ComputerUseAction,
  type ComputerUseActRequest,
  type ComputerUseService,
} from "./types.js";

export { COMPUTER_USE_PROMPT_TEXT };

/** Enough of an image ref for multimodal capture results (mirrors browser_vision). */
export interface ComputerUseScreenshotRef {
  readonly attachmentId: string;
  readonly mediaType: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  readonly bytes: number;
  readonly width: number;
  readonly height: number;
  readonly name?: string;
}

export function computerUseUnavailableMessage(
  env: NodeJS.ProcessEnv = process.env,
  product?: { readonly mode?: string },
): string {
  const envFlag = String(env.XRK_COMPUTER_USE ?? "").trim();
  const productOn =
    product?.mode === "uia" ||
    product?.mode === "background" ||
    product?.mode === "agent-desktop";
  if (envFlag === "" && !productOn) {
    return (
      "Error: computer_use is off (tool not mounted). Enable Plugins → Computer use " +
      "(agent-desktop / UIA / Background) or set XRK_COMPUTER_USE."
    );
  }
  return (
    "Error: no computer_use Provider. Enable Plugins → Computer use " +
    "(agent-desktop recommended) or inject a ComputerUseService " +
    "(CI: XRK_COMPUTER_USE=agent-desktop|uia|memory)."
  );
}

export interface CreateComputerUseToolsOptions {
  readonly service?: ComputerUseService;
  readonly env?: NodeJS.ProcessEnv;
  readonly product?: { readonly mode?: string };
  /** Persist capture PNG so the model request can inline it (mode=vision|som). */
  readonly saveScreenshot?: (
    png: Uint8Array,
  ) => Promise<ComputerUseScreenshotRef>;
  /**
   * Live route image intake (same gate as `read_image`). When false, vision/som
   * still attach a gallery image but the text envelope notes pixels are off-wire.
   */
  readonly routeAllowsImage?: () => boolean;
}

function fail(err: unknown): ToolResultContent {
  if (isComputerUseError(err)) {
    return {
      content: `Error: ${err.message}`,
      isError: true,
      error: { name: "ComputerUseError", code: err.code },
    };
  }
  const message = err instanceof Error ? err.message : String(err);
  return {
    content: `Error: ${message}`,
    isError: true,
    error: { name: "ComputerUseError", code: "COMPUTER_USE_BACKEND" },
  };
}

function parseAction(
  raw: unknown,
  allowed: readonly ComputerUseAction[],
): ComputerUseAction {
  // Models often mirror the CLI verb `press`; product action is `key`.
  const rawAction = String(raw ?? "").trim();
  const action = (
    rawAction === "press" ? "key" : rawAction
  ) as ComputerUseAction;
  if (!(allowed as readonly string[]).includes(action)) {
    const known =
      (COMPUTER_USE_ACTIONS as readonly string[]).includes(action) ||
      rawAction === "press";
    throw new ComputerUseError(
      known
        ? `action=${rawAction} is not available on this computer_use Provider (allowed: ${allowed.join(", ")})`
        : `action must be one of ${allowed.join(", ")}`,
      "COMPUTER_USE_BAD_ARGS",
    );
  }
  return action;
}

function toolDescriptionForDelivery(delivery: string | undefined): string {
  if (delivery === "uia") {
    return (
      "Drive native Windows apps via UI Automation. Prefer keyboard when the AX tree is thin; " +
      "Settings → Computer use → agent-desktop for custom-drawn apps."
    );
  }
  if (delivery === "memory") {
    return "In-memory computer_use Provider (tests).";
  }
  if (delivery === "background") {
    return "Background helper act + UIA capture (needs XRK_COMPUTER_USE_BACKGROUND).";
  }
  // Page-vs-desktop routing lives in web-family guidance — keep this affirmative.
  return (
    "Drive the native desktop via agent-desktop. Prefer headless click/set_value " +
    "(xrkh overlay travels; OS pointer stays put). Thin AX: keyboard/clipboard into the focused app. " +
    "headed=true needs user consent."
  );
}

function parseCoordinate(raw: unknown): readonly [number, number] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw) || raw.length !== 2) {
    throw new ComputerUseError(
      "coordinate must be [x, y] screen pixels",
      "COMPUTER_USE_BAD_ARGS",
    );
  }
  const x = Number(raw[0]);
  const y = Number(raw[1]);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new ComputerUseError(
      "coordinate must be finite [x, y] numbers",
      "COMPUTER_USE_BAD_ARGS",
    );
  }
  return [Math.trunc(x), Math.trunc(y)];
}

/**
 * Model-facing `computer_use` tool.
 * Action enum is scoped to the live Provider delivery — UIA must not advertise
 * the full agent-desktop vocabulary (models then report "empty shells").
 */
export function createComputerUseTools(
  options: CreateComputerUseToolsOptions = {},
): ToolDefinition[] {
  const missing = computerUseUnavailableMessage(
    options.env ?? process.env,
    options.product,
  );
  const delivery = options.service?.delivery;
  const allowedActions = computerUseActionsForDelivery(delivery);

  const tool: ToolDefinition<{
    action?: string;
    mode?: string;
    app?: string;
    element?: number;
    text?: string;
    keys?: string;
    direction?: string;
    amount?: number;
    coordinate?: unknown;
    coordinate2?: unknown;
    coordinateSpace?: string;
    preserveCursor?: boolean;
    headed?: boolean;
    role?: string;
    name?: string;
    exact?: boolean;
    first?: boolean;
    limit?: number;
    property?: string;
    predicate?: string;
    timeoutMs?: number;
    label?: string;
    key?: string;
  }> = {
    name: "computer_use",
    description: toolDescriptionForDelivery(delivery),
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: [...allowedActions],
          description:
            delivery === "agent-desktop" || delivery === undefined
              ? "Action to run (press aliases to key)."
              : `Action to run (delivery=${delivery ?? "unknown"}).`,
        },
        mode: {
          type: "string",
          enum: ["ax", "som", "vision"],
          description:
            "ax = accessibility tree (default). vision/som also return a PNG; on agent-desktop som aliases vision — read indices from the AX tree.",
        },
        app: {
          type: "string",
          description:
            delivery === "uia" || delivery === "background" || delivery === "memory"
              ? "App/window filter for capture, find, focus_window."
              : "App/window filter for capture, find, launch, close_app, focus_window, …",
        },
        element: {
          type: "number",
          description: "1-based element index from the last capture/find.",
        },
        text: {
          type: "string",
          description:
            delivery === "uia" || delivery === "background" || delivery === "memory"
              ? "Text for type/clipboard_set/find (and focus_window title)."
              : "Text for type/set_value/select/clipboard_set/find/wait/overlay.",
        },
        role: {
          type: "string",
          description: "Accessibility role to match (button, textfield, …).",
        },
        name: {
          type: "string",
          description: "Accessible name or label to match.",
        },
        exact: {
          type: "boolean",
          description: "Exact match on name/text (default substring).",
        },
        first: {
          type: "boolean",
          description: "Return only the first match.",
        },
        limit: {
          type: "number",
          description: "Max matches to return.",
        },
        keys: {
          type: "string",
          description: "Key combo for action=key (e.g. ctrl+s, return).",
        },
        key: {
          type: "string",
          description: "Alias of keys= for action=key.",
        },
        direction: {
          type: "string",
          enum: ["up", "down", "left", "right"],
          description: "Scroll direction.",
        },
        amount: {
          type: "number",
          description:
            "Scroll ticks; wait ms when action=wait without selector; drag target element index.",
        },
        coordinate: {
          type: "array",
          items: { type: "number" },
          minItems: 2,
          maxItems: 2,
          description:
            "[x, y] for click/hover/mouse_move/mouse_wheel/drag. Default = last-capture screenshot pixels (window space). Click needs headed=true.",
        },
        coordinate2: {
          type: "array",
          items: { type: "number" },
          minItems: 2,
          maxItems: 2,
          description: "Second [x, y] for drag destination.",
        },
        coordinateSpace: {
          type: "string",
          enum: ["window", "screen"],
          description:
            "window (default) = last-capture screenshot pixels; screen = absolute desktop pixels.",
        },
        preserveCursor: {
          type: "boolean",
          description:
            "After headed click, restore the user's pointer (default true). false keeps it at the click point.",
        },
        headed: {
          type: "boolean",
          description: "Real mouse (--headed). Needs user consent.",
        },
        property: {
          type: "string",
          description:
            delivery === "agent-desktop" || delivery === undefined
              ? "get/is: text|value|title|bounds|role|states / visible|enabled|checked|…"
              : "agent-desktop get/is only.",
        },
        predicate: {
          type: "string",
          description:
            delivery === "agent-desktop" || delivery === undefined
              ? "wait predicate; open_system_surface id; launch=activate; click --wait-for as role:text (button:Send)."
              : "agent-desktop wait/launch/click helpers only.",
        },
        timeoutMs: {
          type: "number",
          description: "Wait timeout in milliseconds.",
        },
        label: {
          type: "string",
          description:
            delivery === "agent-desktop" || delivery === undefined
              ? "cursor-overlay intent (action=overlay or any act). off disables."
              : "agent-desktop overlay only.",
        },
      },
      required: ["action"],
    },
    presentCall: (args) => ({
      card: "generic",
      title: "Computer use",
      kind: "execute",
      rawInput: args,
    }),
    async execute(args, signal) {
      if (!options.service) {
        return {
          content: missing,
          isError: true,
          error: {
            name: "ComputerUseError",
            code: "COMPUTER_USE_UNAVAILABLE",
          },
        };
      }
      try {
        const action = parseAction(args?.action, allowedActions);
        if (action === "capture") {
          const multimodal =
            options.routeAllowsImage === undefined
              ? undefined
              : options.routeAllowsImage();
          const snap = await options.service.capture(
            {
              ...(args?.mode !== undefined
                ? { mode: String(args.mode) as "ax" | "som" | "vision" }
                : {}),
              ...(args?.app !== undefined ? { app: String(args.app) } : {}),
            },
            signal,
          );
          const png = snap.screenshotPng;
          if (png && png.byteLength > 0) {
            const save = options.saveScreenshot;
            if (!save) {
              return {
                content:
                  "Error: desktop screenshot captured but no attachment store is wired, so vision cannot see it.",
                isError: true,
                error: {
                  name: "ComputerUseError",
                  code: "COMPUTER_USE_BACKEND",
                },
              };
            }
            const ref = await save(png);
            const text = formatCaptureEnvelope({
              snapshotText: snap.text,
              mode: snap.mode,
              attachmentId: ref.attachmentId,
              elementCount: snap.elements.length,
              hollow: /hollow AX/i.test(snap.note ?? ""),
              ...(multimodal !== undefined ? { multimodal } : {}),
            });
            return {
              content: [
                { type: "text" as const, text },
                { type: "image" as const, attachment: ref },
              ],
              meta: {
                mode: snap.mode,
                attachmentId: ref.attachmentId,
                ...(multimodal === false ? { textOnlyRoute: true } : {}),
              },
            };
          }
          return {
            content: formatCaptureEnvelope({
              snapshotText: snap.text,
              mode: snap.mode,
              elementCount: snap.elements.length,
              hollow: /hollow AX/i.test(snap.note ?? ""),
              ...(multimodal !== undefined ? { multimodal } : {}),
            }),
            meta: {
              mode: snap.mode,
              ...(multimodal === false ? { textOnlyRoute: true } : {}),
            },
          };
        }
        if (action === "list_windows") {
          const windows = await options.service.listWindows(signal);
          return { content: formatWindowsList(windows) };
        }
        if (action === "find") {
          const findFn = options.service.find?.bind(options.service);
          if (findFn === undefined) {
            throw new ComputerUseError(
              "find is not supported by this computer_use Provider",
              "COMPUTER_USE_UNAVAILABLE",
            );
          }
          const multimodal =
            options.routeAllowsImage === undefined
              ? undefined
              : options.routeAllowsImage();
          const snap = await findFn(
            {
              ...(args?.role !== undefined ? { role: String(args.role) } : {}),
              ...(args?.name !== undefined ? { name: String(args.name) } : {}),
              ...(args?.text !== undefined ? { text: String(args.text) } : {}),
              ...(args?.app !== undefined ? { app: String(args.app) } : {}),
              ...(args?.exact === true ? { exact: true } : {}),
              ...(args?.first === true ? { first: true } : {}),
              ...(args?.limit !== undefined
                ? { limit: Number(args.limit) }
                : {}),
            },
            signal,
          );
          return {
            content: formatCaptureEnvelope({
              snapshotText: snap.text,
              mode: snap.mode,
              elementCount: snap.elements.length,
              hollow: /hollow AX/i.test(snap.note ?? ""),
              ...(multimodal !== undefined ? { multimodal } : {}),
            }),
            meta: { mode: snap.mode, action: "find" },
          };
        }
        const coordinate = parseCoordinate(args?.coordinate);
        const coordinate2 = parseCoordinate(args?.coordinate2);
        const actRequest: ComputerUseActRequest = {
          action,
          ...(args?.element !== undefined
            ? { element: Number(args.element) }
            : {}),
          ...(args?.text !== undefined ? { text: String(args.text) } : {}),
          ...(args?.keys !== undefined
            ? { keys: String(args.keys) }
            : args?.key !== undefined
              ? { keys: String(args.key) }
              : {}),
          ...(args?.direction !== undefined
            ? {
                direction: String(args.direction) as
                  | "up"
                  | "down"
                  | "left"
                  | "right",
              }
            : {}),
          ...(args?.amount !== undefined
            ? { amount: Number(args.amount) }
            : {}),
          ...(coordinate !== undefined ? { coordinate } : {}),
          ...(coordinate2 !== undefined ? { coordinate2 } : {}),
          ...(args?.coordinateSpace === "screen" ||
          args?.coordinateSpace === "window"
            ? { coordinateSpace: args.coordinateSpace }
            : {}),
          ...(args?.preserveCursor === false
            ? { preserveCursor: false }
            : {}),
          ...(args?.headed === true ? { headed: true } : {}),
          ...(args?.app !== undefined ? { app: String(args.app) } : {}),
          ...(args?.property !== undefined
            ? { property: String(args.property) }
            : {}),
          ...(args?.predicate !== undefined
            ? { predicate: String(args.predicate) }
            : {}),
          ...(args?.timeoutMs !== undefined
            ? { timeoutMs: Number(args.timeoutMs) }
            : {}),
          ...(args?.label !== undefined ? { label: String(args.label) } : {}),
        };
        const result = await options.service.act(actRequest, signal);
        if (result.capture?.screenshotPng && options.saveScreenshot) {
          const ref = await options.saveScreenshot(result.capture.screenshotPng);
          return {
            content: [
              { type: "text" as const, text: formatActResult(result) },
              { type: "image" as const, attachment: ref },
            ],
            meta: { action: result.action, attachmentId: ref.attachmentId },
          };
        }
        return { content: formatActResult(result) };
      } catch (err) {
        return fail(err);
      }
    },
    isConcurrencySafe: (args) =>
      COMPUTER_USE_READ_ACTIONS.has(String(args?.action ?? "")),
    // Fat AX/vision schema — keep off standing tools[] until tool_search.
    exposure: "deferred",
  };
  return [tool];
}
