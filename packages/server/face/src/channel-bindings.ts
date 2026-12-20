/**
 * Channel Account / Binding / SessionRoute store (0.9 outsource sandbox).
 * Persists under `{XRK_HOME}/channel-bindings.json`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export type ChannelAccountKind = "im" | "a2a" | "acp" | "custom";

export interface ChannelAccount {
  readonly id: string;
  readonly kind: ChannelAccountKind;
  readonly label: string;
  /** Opaque connector handle (gateway id, peer url, …). */
  readonly handle?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ChannelBinding {
  readonly id: string;
  readonly accountId: string;
  /** Platform chat / room / peer key. */
  readonly chatKey: string;
  /** Target Face workspace (usually kind=channel). */
  readonly workspaceId: string;
  /** Optional roster member or session pin. */
  readonly memberId?: string;
  readonly sessionId?: string;
  readonly updatedAt: number;
}

export interface ChannelSessionRoute {
  readonly sessionId: string;
  readonly accountId: string;
  readonly chatKey: string;
  readonly workspaceId: string;
  readonly lastOutboundAt?: number;
}

export interface ChannelBindingsDoc {
  readonly version: 1;
  readonly accounts: readonly ChannelAccount[];
  readonly bindings: readonly ChannelBinding[];
  readonly routes: readonly ChannelSessionRoute[];
}

const EMPTY: ChannelBindingsDoc = {
  version: 1,
  accounts: [],
  bindings: [],
  routes: [],
};

function storePath(productHome: string): string {
  return path.join(path.resolve(productHome), "channel-bindings.json");
}

function readDoc(productHome: string): ChannelBindingsDoc {
  const file = storePath(productHome);
  if (!existsSync(file)) return EMPTY;
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (!raw || typeof raw !== "object") return EMPTY;
    const o = raw as Record<string, unknown>;
    return {
      version: 1,
      accounts: Array.isArray(o.accounts) ? (o.accounts as ChannelAccount[]) : [],
      bindings: Array.isArray(o.bindings) ? (o.bindings as ChannelBinding[]) : [],
      routes: Array.isArray(o.routes) ? (o.routes as ChannelSessionRoute[]) : [],
    };
  } catch {
    return EMPTY;
  }
}

function writeDoc(productHome: string, doc: ChannelBindingsDoc): void {
  const root = path.resolve(productHome);
  mkdirSync(root, { recursive: true });
  writeFileSync(storePath(productHome), `${JSON.stringify(doc, null, 2)}\n`, "utf8");
}

function mintId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export class ChannelBindingsStore {
  constructor(private readonly productHome: string) {}

  list(): ChannelBindingsDoc {
    return readDoc(this.productHome);
  }

  upsertAccount(
    input: Omit<ChannelAccount, "id" | "createdAt" | "updatedAt"> & {
      readonly id?: string;
    },
  ): ChannelAccount {
    const doc = readDoc(this.productHome);
    const now = Date.now();
    const id = input.id?.trim() || mintId("acct");
    const prev = doc.accounts.find((a) => a.id === id);
    const next: ChannelAccount = {
      id,
      kind: input.kind,
      label: input.label.trim() || id,
      ...(input.handle ? { handle: input.handle } : {}),
      createdAt: prev?.createdAt ?? now,
      updatedAt: now,
    };
    const accounts = [...doc.accounts.filter((a) => a.id !== id), next];
    writeDoc(this.productHome, { ...doc, accounts });
    return next;
  }

  /**
   * Resolve inbound chat → workspace / session.
   * Prefer explicit binding; else last route for same account+chatKey.
   */
  resolveIngress(input: {
    readonly accountId: string;
    readonly chatKey: string;
  }): {
    readonly workspaceId?: string;
    readonly sessionId?: string;
    readonly memberId?: string;
    readonly bindingId?: string;
  } {
    const doc = readDoc(this.productHome);
    const key = input.chatKey.trim();
    const acct = input.accountId.trim();
    const hit = doc.bindings.find(
      (b) => b.accountId === acct && b.chatKey === key,
    );
    if (hit) {
      return {
        workspaceId: hit.workspaceId,
        ...(hit.sessionId ? { sessionId: hit.sessionId } : {}),
        ...(hit.memberId ? { memberId: hit.memberId } : {}),
        bindingId: hit.id,
      };
    }
    const route = [...doc.routes]
      .reverse()
      .find((r) => r.accountId === acct && r.chatKey === key);
    if (route) {
      return {
        workspaceId: route.workspaceId,
        sessionId: route.sessionId,
      };
    }
    return {};
  }

  upsertBinding(
    input: Omit<ChannelBinding, "id" | "updatedAt"> & { readonly id?: string },
  ): ChannelBinding {
    const doc = readDoc(this.productHome);
    const now = Date.now();
    const id = input.id?.trim() || mintId("bind");
    const next: ChannelBinding = {
      id,
      accountId: input.accountId.trim(),
      chatKey: input.chatKey.trim(),
      workspaceId: input.workspaceId.trim(),
      ...(input.memberId ? { memberId: input.memberId.trim() } : {}),
      ...(input.sessionId ? { sessionId: input.sessionId.trim() } : {}),
      updatedAt: now,
    };
    const bindings = [
      ...doc.bindings.filter(
        (b) =>
          !(
            b.accountId === next.accountId &&
            b.chatKey === next.chatKey &&
            b.workspaceId === next.workspaceId
          ) && b.id !== id,
      ),
      next,
    ];
    writeDoc(this.productHome, { ...doc, bindings });
    return next;
  }

  /** Record last outbound / inbound session route for reply affinity. */
  touchRoute(input: {
    readonly sessionId: string;
    readonly accountId: string;
    readonly chatKey: string;
    readonly workspaceId: string;
  }): ChannelSessionRoute {
    const doc = readDoc(this.productHome);
    const now = Date.now();
    const next: ChannelSessionRoute = {
      sessionId: input.sessionId.trim(),
      accountId: input.accountId.trim(),
      chatKey: input.chatKey.trim(),
      workspaceId: input.workspaceId.trim(),
      lastOutboundAt: now,
    };
    const routes = [
      ...doc.routes.filter((r) => r.sessionId !== next.sessionId),
      next,
    ].slice(-200);
    writeDoc(this.productHome, { ...doc, routes });
    return next;
  }
}
