import { afterEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { applyAgent, pluginStepArgs, type RunCommand } from "../src/core/agentSetup";
import { agentTargets, isMarketplaceRegistered, MCP_SERVER_NAME, type AgentTarget } from "../src/core/agentTargets";
import { legacyRepositorySlug, PRODUCT, repositorySlug } from "../src/core/product";
import { cleanupTempDirs, tempDir } from "./helpers/claudeConfig";

afterEach(cleanupTempDirs);

const byId = (home: string, id: string): AgentTarget =>
  agentTargets({ home, platform: "linux", env: {} }).find((t) => t.id === id)!;

function recorder(exitFor: (args: string[]) => number = () => 0) {
  const calls: string[][] = [];
  const run: RunCommand = (cli, args) => { calls.push([cli, ...args]); return exitFor(args); };
  return { calls, run };
}

test("claude install appends --yes only when asked", () => {
  const withYes = recorder();
  applyAgent(byId("/h", "claude"), "install", true, withYes.run);
  expect(withYes.calls[0]).not.toContain("--yes");
  expect(withYes.calls[1]).toContain("install");
  expect(withYes.calls[1]!.at(-1)).toBe("--yes");

  const without = recorder();
  applyAgent(byId("/h", "claude"), "install", false, without.run);
  expect(without.calls[1]).not.toContain("--yes");
});

test("codex never gets --yes", () => {
  const { calls, run } = recorder();
  applyAgent(byId("/h", "codex"), "install", true, run);
  expect(calls.flat()).not.toContain("--yes");
  expect(pluginStepArgs("codex", ["plugin", "install", "x"], true)).toEqual(["plugin", "install", "x"]);
});

// writes a claude known_marketplaces.json registering our marketplace name to `repo`
function claudeWithMarketplace(repo: string): AgentTarget {
  const claude = byId(tempDir(), "claude");
  if (claude.integration.kind !== "plugin") throw new Error("expected plugin");
  const [known] = claude.integration.marketplaceSources;
  mkdirSync(dirname(known!), { recursive: true });
  writeFileSync(known!, JSON.stringify({ [PRODUCT.plugin.marketplace]: { source: { source: "github", repo } } }));
  return claude;
}

test("a failing marketplace add is tolerated only when the existing entry is ours", () => {
  const { calls, run } = recorder((args) => (args[1] === "marketplace" ? 1 : 0));
  const results = applyAgent(claudeWithMarketplace(repositorySlug()), "install", false, run);
  expect(results.map((r) => r.status)).toEqual(["skipped", "ok"]);
  expect(calls).toHaveLength(2);
});

test("a same-named marketplace from another source stops the install", () => {
  const { calls, run } = recorder((args) => (args[1] === "marketplace" ? 1 : 0));
  const results = applyAgent(claudeWithMarketplace("someone/else"), "install", true, run);
  expect(results).toEqual([expect.objectContaining({ status: "failed", text: expect.stringContaining("another source") })]);
  expect(calls).toHaveLength(1);
});

test("a failing marketplace add with nothing registered is a failure", () => {
  const { run } = recorder((args) => (args[1] === "marketplace" ? 1 : 0));
  expect(applyAgent(byId(tempDir(), "claude"), "install", false, run)).toEqual([expect.objectContaining({ status: "failed" })]);
});

test("a failing install is reported and counted", () => {
  const { run } = recorder((args) => (args[1] === "install" ? 2 : 0));
  const results = applyAgent(byId("/h", "claude"), "install", false, run);
  expect(results.at(-1)).toMatchObject({ status: "failed" });
});

test("a failing uninstall is reported while the plugin is still installed", () => {
  const home = tempDir();
  const claude = byId(home, "claude");
  if (claude.integration.kind !== "plugin") throw new Error("expected plugin");
  mkdirSync(dirname(claude.integration.registry), { recursive: true });
  writeFileSync(claude.integration.registry, JSON.stringify({ plugins: { "zyndiff-review@zyndiff-local": [] } }));
  const { calls, run } = recorder(() => 1);
  const results = applyAgent(claude, "remove", true, run);
  expect(results).toEqual([expect.objectContaining({ status: "failed", text: expect.stringContaining("still registered") })]);
  expect(calls[0]).toContain("uninstall");
});

test("a failing uninstall of an already-gone plugin moves on to the marketplace", () => {
  const { calls, run } = recorder((args) => (args[1] === "uninstall" ? 1 : 0));
  const results = applyAgent(byId(tempDir(), "claude"), "remove", true, run);
  expect(results.map((r) => r.status)).toEqual(["skipped", "ok"]);
  expect(calls).toHaveLength(2);
});

test("remove also drops the marketplace, tolerating one that's already gone", () => {
  const { calls, run } = recorder((args) => (args[1] === "marketplace" ? 1 : 0));
  const results = applyAgent(byId("/h", "codex"), "remove", false, run);
  expect(calls.map((call) => call.slice(1, 3))).toEqual([["plugin", "remove"], ["plugin", "marketplace"]]);
  expect(results.map((r) => r.status)).toEqual(["ok", "skipped"]);
  expect(results[1]!.text).toContain("already removed");
});

test("a config i/o error fails that agent instead of throwing", () => {
  const home = tempDir();
  writeFileSync(join(home, ".cursor"), "a file where the config dir should be");
  const results = applyAgent(byId(home, "cursor"), "install", true);
  expect(results).toEqual([expect.objectContaining({ status: "failed" })]);
  expect(results[0]!.text).toContain(join(home, ".cursor", "mcp.json"));
});

test("a failed marketplace removal fails while the marketplace is still registered", () => {
  const home = tempDir();
  const codex = byId(home, "codex");
  if (codex.integration.kind !== "plugin") throw new Error("expected plugin");
  mkdirSync(dirname(codex.integration.registry), { recursive: true });
  writeFileSync(codex.integration.registry, `[marketplaces.${PRODUCT.plugin.marketplace}]\nsource = "https://github.com/${repositorySlug()}"\n`);
  const { run } = recorder((args) => (args[1] === "marketplace" ? 1 : 0));
  const results = applyAgent(codex, "remove", false, run);
  expect(results.map((r) => r.status)).toEqual(["ok", "failed"]);
  expect(results[1]!.text).toContain("still registered");
});

test("a cli that throws on spawn is a failed step, not a crash", () => {
  const run: RunCommand = () => { throw new Error("bad CPU type in executable"); };
  expect(applyAgent(byId("/h", "claude"), "install", false, run).at(-1)).toMatchObject({ status: "failed" });
});

test("mcp-config install then remove on a real file", () => {
  const home = tempDir();
  const cursor = byId(home, "cursor");
  const path = join(home, ".cursor", "mcp.json");
  expect(applyAgent(cursor, "install", true)[0]).toMatchObject({ status: "ok", text: `created → ${path}` });
  expect(JSON.parse(readFileSync(path, "utf8")).mcpServers[MCP_SERVER_NAME]).toBeDefined();
  expect(applyAgent(cursor, "install", true)[0]!.text).toStartWith("unchanged");
  expect(applyAgent(cursor, "remove", true)[0]!.text).toStartWith("removed");
  expect(applyAgent(cursor, "remove", true)[0]).toMatchObject({ status: "skipped" });
});

test("non-json config is skipped with a snippet, never rewritten", () => {
  const home = tempDir();
  const zed = byId(home, "zed");
  if (zed.integration.kind !== "mcp-config") throw new Error("expected mcp-config");
  const { path } = zed.integration;
  const original = '// zed\n{ "theme": "x" }\n';
  Bun.spawnSync({ cmd: ["node", "-e", `require("fs").mkdirSync(require("path").dirname(${JSON.stringify(path)}),{recursive:true})`] });
  writeFileSync(path, original);
  const [install] = applyAgent(zed, "install", true);
  expect(install).toMatchObject({ status: "skipped" });
  expect(install!.detail).toContain("context_servers");
  expect(applyAgent(zed, "remove", true)[0]).toMatchObject({ status: "skipped", text: expect.stringContaining("nothing to remove") });
  expect(readFileSync(path, "utf8")).toBe(original);
});

test("removing from a non-json config that still has the entry fails, so uninstall stops", () => {
  const home = tempDir();
  const zed = byId(home, "zed");
  if (zed.integration.kind !== "mcp-config") throw new Error("expected mcp-config");
  const { path } = zed.integration;
  const original = `// zed\n{ "context_servers": { "${MCP_SERVER_NAME}": {} } }\n`;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, original);
  expect(applyAgent(zed, "remove", true)[0]).toMatchObject({ status: "failed", text: expect.stringContaining("by hand") });
  expect(readFileSync(path, "utf8")).toBe(original);
});

test("setup leaves an old-slug marketplace alone: no remove, no failed add", () => {
  const { calls, run } = recorder((args) => (args[1] === "marketplace" ? 1 : 0));
  const results = applyAgent(claudeWithMarketplace(legacyRepositorySlug()), "install", false, run);
  expect(calls.filter((c) => c[3] === "remove")).toEqual([]);
  expect(results[0]).toMatchObject({ status: "skipped" });
});

test("remove cleans up an old-slug marketplace, since it is ours", () => {
  const claude = claudeWithMarketplace(legacyRepositorySlug());
  if (claude.integration.kind !== "plugin") throw new Error("expected plugin");
  expect(isMarketplaceRegistered(claude.integration)).toBe(true);
  const { calls, run } = recorder();
  applyAgent(claude, "remove", false, run);
  expect(calls.map((c) => c.slice(2, 4).join(" "))).toContain("marketplace remove");
});
