import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AgentTeamGraph } from "../src/agent-team-graph.js";
import { FaceSubagentRegistry } from "../src/subagent-registry.js";

const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("agent team graph", () => {
  it("stores delegation edges and peer links", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "xrk-team-"));
    temps.push(dir);
    const registryPath = path.join(dir, "subagents.json");
    const graphPath = path.join(dir, "agent-team-graph.json");
    const graph = new AgentTeamGraph(graphPath);
    const registry = new FaceSubagentRegistry(registryPath, {
      onAttach: (link) => graph.recordDelegation(link),
    });
    registry.attach({
      parentSessionId: "root",
      childSessionId: "child-a",
      mode: "one-shot",
      label: "researcher",
    });
    registry.attach({
      parentSessionId: "root",
      childSessionId: "fork-1",
      mode: "fork",
      label: "fork",
    });
    graph.linkPeers("child-a", "child-b", "review");

    const view = graph.view("root");
    expect(view.nodes.map((node) => node.id).sort()).toEqual([
      "child-a",
      "child-b",
      "root",
    ]);
    expect(
      view.edges.some((edge) => edge.kind === "delegates" && edge.to === "child-a"),
    ).toBe(true);
    expect(view.edges.some((edge) => edge.kind === "peer")).toBe(true);
    expect(view.edges.some((edge) => edge.to === "fork-1")).toBe(false);

    const cold = new AgentTeamGraph(graphPath);
    const again = cold.view("root");
    expect(again.edges).toHaveLength(view.edges.length);
    const raw = JSON.parse(readFileSync(graphPath, "utf8")) as { edges: unknown[] };
    expect(raw.edges.length).toBeGreaterThan(0);
  });

  it("derives delegator / worker / observer roles from edges", () => {
    const graph = new AgentTeamGraph();
    const registry = new FaceSubagentRegistry(undefined, {
      onAttach: (link) => graph.recordDelegation(link),
    });
    registry.attach({
      parentSessionId: "root",
      childSessionId: "worker-1",
      mode: "one-shot",
      label: "researcher",
    });
    graph.linkPeers("root", "watcher");

    expect(graph.roleOf("root")).toBe("delegator");
    expect(graph.roleOf("worker-1")).toBe("worker");
    expect(graph.roleOf("watcher")).toBe("observer");

    const byId = new Map(graph.view("root").nodes.map((n) => [n.id, n.role]));
    expect(byId.get("root")).toBe("delegator");
    expect(byId.get("worker-1")).toBe("worker");
    expect(byId.get("watcher")).toBe("observer");
  });

  it("lets an explicit role override the derived one, and clears back", () => {
    const graph = new AgentTeamGraph();
    const registry = new FaceSubagentRegistry(undefined, {
      onAttach: (link) => graph.recordDelegation(link),
    });
    registry.attach({
      parentSessionId: "root",
      childSessionId: "child",
      mode: "one-shot",
      label: "child",
    });

    // Promote the worker to a delegator (it will run its own sub-team).
    expect(graph.setRole("child", "delegator")).toBe("delegator");
    expect(graph.roleOf("child")).toBe("delegator");
    expect(graph.roleOverrides()).toEqual({ child: "delegator" });
    // Override wins even though an edge says otherwise.
    expect(graph.setRole("root", "observer")).toBe("observer");

    // Clearing falls back to the derived role.
    expect(graph.setRole("child", undefined)).toBe("worker");
    expect(graph.setRole("root", undefined)).toBe("delegator");
    expect(graph.setRole("", "worker")).toBeUndefined();
  });

  it("persists explicit roles and ignores unknown role strings", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "xrk-team-role-"));
    temps.push(dir);
    const graphPath = path.join(dir, "agent-team-graph.json");
    const graph = new AgentTeamGraph(graphPath);
    graph.setRole("root", "delegator");
    graph.setRole("watcher", "observer");

    const cold = new AgentTeamGraph(graphPath);
    expect(cold.roleOverrides()).toEqual({
      root: "delegator",
      watcher: "observer",
    });
    expect(cold.roleOf("watcher")).toBe("observer");

    const raw = JSON.parse(readFileSync(graphPath, "utf8")) as {
      roles?: Record<string, string>;
    };
    expect(raw.roles).toEqual({ root: "delegator", watcher: "observer" });
  });

  it("auto peer-meshes same-parent siblings without overwriting custom labels", () => {
    const graph = new AgentTeamGraph();
    const registry = new FaceSubagentRegistry(undefined, {
      onAttach: (link) => graph.recordDelegation(link),
    });
    registry.attach({
      parentSessionId: "root",
      childSessionId: "a",
      mode: "one-shot",
      label: "a",
    });
    registry.attach({
      parentSessionId: "root",
      childSessionId: "b",
      mode: "continuable",
      label: "b",
    });
    registry.attach({
      parentSessionId: "root",
      childSessionId: "c",
      mode: "one-shot",
      label: "c",
    });

    const peersOfA = graph.neighbors("a", "peer").map((n) => n.id).sort();
    expect(peersOfA).toEqual(["b", "c"]);
    expect(graph.neighbors("b", "peer").map((n) => n.id).sort()).toEqual([
      "a",
      "c",
    ]);
    const ab = graph.neighbors("a", "peer").find((n) => n.id === "b");
    expect(ab?.label).toBe("sibling");

    graph.linkPeers("a", "b", "review");
    expect(graph.neighbors("a", "peer").find((n) => n.id === "b")?.label).toBe(
      "review",
    );
    // Remesh must not clobber the custom label.
    graph.rebuildDelegations(registry.entries());
    expect(graph.neighbors("a", "peer").find((n) => n.id === "b")?.label).toBe(
      "review",
    );
    expect(graph.neighbors("a", "peer").find((n) => n.id === "c")?.label).toBe(
      "sibling",
    );
  });

  it("rebuildDelegations drops closed children so they cannot haunt as observers", () => {
    const graph = new AgentTeamGraph();
    const registry = new FaceSubagentRegistry(undefined, {
      onAttach: (link) => graph.recordDelegation(link),
    });
    registry.attach({
      parentSessionId: "root",
      childSessionId: "keep",
      mode: "continuable",
      label: "文献检索员",
    });
    registry.attach({
      parentSessionId: "root",
      childSessionId: "gone",
      mode: "one-shot",
      label: "文献检索员",
    });
    expect(graph.view("root").nodes.map((n) => n.id).sort()).toEqual([
      "gone",
      "keep",
      "root",
    ]);

    registry.detach("gone");
    graph.rebuildDelegations(registry.entries());

    const view = graph.view("root");
    expect(view.nodes.map((n) => n.id).sort()).toEqual(["keep", "root"]);
    expect(view.nodes.some((n) => n.id === "gone")).toBe(false);
    expect(view.nodes.every((n) => n.role !== "observer")).toBe(true);
    // Explicit peer-only watchers survive a rebuild.
    graph.linkPeers("root", "watcher", "observe");
    graph.rebuildDelegations(registry.entries());
    expect(graph.view("root").nodes.map((n) => n.id).sort()).toEqual([
      "keep",
      "root",
      "watcher",
    ]);
  });

  it("unlinks peers, removes observer nodes, and reports neighbors/depth", () => {
    const graph = new AgentTeamGraph();
    const registry = new FaceSubagentRegistry(undefined, {
      onAttach: (link) => graph.recordDelegation(link),
    });
    registry.attach({
      parentSessionId: "root",
      childSessionId: "worker-1",
      mode: "one-shot",
      label: "worker",
    });
    registry.attach({
      parentSessionId: "worker-1",
      childSessionId: "worker-2",
      mode: "one-shot",
      label: "nested",
    });
    graph.linkPeers("root", "watcher", "observe");
    graph.linkPeers("worker-1", "watcher", "review");

    expect(graph.depthFrom("root", "root")).toBe(0);
    expect(graph.depthFrom("root", "worker-1")).toBe(1);
    expect(graph.depthFrom("root", "worker-2")).toBe(2);
    expect(graph.depthFrom("root", "watcher")).toBeUndefined();

    const peers = graph.neighbors("root", "peer");
    expect(peers.map((p) => p.id)).toEqual(["watcher"]);
    expect(graph.neighbors("worker-1", "delegates").some((n) => n.id === "worker-2")).toBe(
      true,
    );

    expect(graph.unlinkPeers("worker-1", "watcher")).toBe(true);
    expect(graph.neighbors("worker-1", "peer")).toEqual([]);

    expect(graph.removeNode("watcher")).toBe(true);
    const view = graph.view("root");
    expect(view.nodes.map((n) => n.id).sort()).toEqual([
      "root",
      "worker-1",
      "worker-2",
    ]);
    expect(view.nodes.find((n) => n.id === "worker-2")?.depth).toBe(2);
    expect(graph.unlinkPeers("root", "missing")).toBe(false);
  });

  it("removeNode strips delegates edges so wiped sessions cannot haunt the graph", () => {
    const graph = new AgentTeamGraph();
    const registry = new FaceSubagentRegistry(undefined, {
      onAttach: (link) => graph.recordDelegation(link),
    });
    registry.attach({
      parentSessionId: "root",
      childSessionId: "child",
      mode: "continuable",
      label: "施工员",
    });
    expect(graph.view("root").nodes.map((n) => n.id).sort()).toEqual([
      "child",
      "root",
    ]);

    expect(graph.removeNode("child")).toBe(true);
    // Parent with no remaining edges is swept as a degree-zero island.
    expect(graph.view("root").nodes.map((n) => n.id)).toEqual(["root"]);
    expect(graph.view("root").edges).toEqual([]);
    expect(graph.labelOf("child")).toBeUndefined();
  });

  it("pruneMissingSessions drops ghosts and zero-edge islands not in the store", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "xrk-team-prune-"));
    temps.push(dir);
    const graphPath = path.join(dir, "agent-team-graph.json");
    const graph = new AgentTeamGraph(graphPath);
    const registry = new FaceSubagentRegistry(undefined, {
      onAttach: (link) => graph.recordDelegation(link),
    });
    registry.attach({
      parentSessionId: "alive-root",
      childSessionId: "alive-child",
      mode: "one-shot",
      label: "调研员",
    });
    registry.attach({
      parentSessionId: "dead-root",
      childSessionId: "dead-child",
      mode: "one-shot",
      label: "ghost",
    });
    graph.linkPeers("alive-root", "ghost-watcher", "observe");

    const removed = graph.pruneMissingSessions(
      new Set(["alive-root", "alive-child"]),
    );
    expect(removed).toBeGreaterThan(0);
    const view = graph.view("alive-root");
    expect(view.nodes.map((n) => n.id).sort()).toEqual([
      "alive-child",
      "alive-root",
    ]);
    expect(view.nodes.some((n) => n.id.startsWith("dead"))).toBe(false);
    expect(view.nodes.some((n) => n.id === "ghost-watcher")).toBe(false);
    expect(graph.labelOf("alive-child")).toBe("调研员");

    const cold = new AgentTeamGraph(graphPath);
    expect(cold.view("alive-root").nodes.map((n) => n.id).sort()).toEqual([
      "alive-child",
      "alive-root",
    ]);
  });
});
