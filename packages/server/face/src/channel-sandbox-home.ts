/**
 * Default outsource sandbox desks: `{XRK_HOME}/channel-sandboxes/<slug>/`.
 * Same shape as 干员 `{XRK_HOME}/agent-homes/<memberId>/` — UI mints without a
 * folder picker; callers may still pass an absolute path to reuse a desk.
 */
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { resolveXrkHome } from "@xrkseek/server-config";

/** Root for Host-minted outsource sandboxes. */
export function channelSandboxesRoot(productHome?: string): string {
  const root = path.resolve(productHome ?? resolveXrkHome());
  return path.join(root, "channel-sandboxes");
}

function slugifyTitle(title: string): string {
  const raw = title
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return raw || "sandbox";
}

/**
 * Allocate a fresh desk directory under channel-sandboxes (mkdir).
 * Collisions append -2, -3, …
 */
export function mintDefaultChannelSandboxDir(
  productHome: string,
  title: string,
): string {
  const root = channelSandboxesRoot(productHome);
  mkdirSync(root, { recursive: true });
  const base = slugifyTitle(title);
  let dir = path.join(root, base);
  let n = 1;
  while (existsSync(dir)) {
    n += 1;
    dir = path.join(root, `${base}-${n}`);
  }
  mkdirSync(dir, { recursive: true });
  return dir;
}
