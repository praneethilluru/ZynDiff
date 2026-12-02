import { afterEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { cleanupTempDirs, healthyConfigDir, staleConfigDir, tempDir, writeFile } from "./helpers/claudeConfig";
import { diagnoseClaudePlugins, hasStaleLegacyPlugin, readClaudePluginState } from "../src/utils/claudePlugins";

afterEach(() => { delete process.env.CLAUDE_CONFIG_DIR; cleanupTempDirs(); });

const commands = (dir: string, productPath?: string) =>
  diagnoseClaudePlugins(readClaudePluginState(dir), productPath).plan.map((step) => step.args.join(" "));

const levels = (dir: string, productPath?: string) =>
  diagnoseClaudePlugins(readClaudePluginState(dir), productPath).checks.map((check) => check.level);

describe("readClaudePluginState", () => {
  it("reads both legacy plugins, the marketplace, the enabled flag, and the wired MCP server", () => {
    const state = readClaudePluginState(staleConfigDir());
    expect(state.legacy.map((p) => p.key)).toEqual(["diffle-review@diffle-local", "diffle-review-hook@diffle-local"]);
    expect(state.legacy[0]!.version).toBe("0.1.1");
    expect(state.legacyEnabled).toEqual(["diffle-review@diffle-local"]);
    expect(state.legacyMarketplaces).toEqual(["diffle-local"]);
    expect(state.legacyMcpServers).toEqual([{ plugin: "diffle-review@diffle-local", server: "diffle" }]);
    expect(state.product).toEqual([]);
    expect(state.unreadable).toEqual([]);
  });

  it("honours CLAUDE_CONFIG_DIR when no dir is passed", () => {
    process.env.CLAUDE_CONFIG_DIR = staleConfigDir();
    expect(readClaudePluginState().legacy).toHaveLength(2);
  });

  it("tolerates a missing config dir, missing files, and malformed json", () => {
    const missing = join(tempDir(), "nope");
    const state = readClaudePluginState(missing);
    expect(state.legacy).toEqual([]);
    expect(state.unreadable).toHaveLength(3);
    expect(state.unreadable.every((path) => path.startsWith(missing))).toBe(true);

    const broken = tempDir();
    writeFile(join(broken, "plugins", "installed_plugins.json"), "{ not json");
    writeFile(join(broken, "settings.json"), "[]");
    const brokenState = readClaudePluginState(broken);
    expect(brokenState.legacy).toEqual([]);
    expect(brokenState.unreadable.some((path) => path.endsWith("installed_plugins.json"))).toBe(true);
    expect(brokenState.unreadable.some((path) => path.endsWith("settings.json"))).toBe(true);
  });

  it("accepts a bare object where an array of installs is expected", () => {
    const dir = tempDir();
    writeFile(join(dir, "plugins", "installed_plugins.json"), {
      plugins: { "diffle-review@diffle-local": { version: "0.1.1", installPath: "" }, "broken@diffle-local": null },
    });
    const state = readClaudePluginState(dir);
    expect(state.legacy).toEqual([{ key: "diffle-review@diffle-local", name: "diffle-review", marketplace: "diffle-local", version: "0.1.1", installPath: "" }]);
  });
});

describe("hasStaleLegacyPlugin", () => {
  it("is true only while nothing has replaced the legacy plugin", () => {
    expect(hasStaleLegacyPlugin(readClaudePluginState(staleConfigDir()))).toBe(true);
    expect(hasStaleLegacyPlugin(readClaudePluginState(staleConfigDir({ withProduct: true })))).toBe(false);
    expect(hasStaleLegacyPlugin(readClaudePluginState(healthyConfigDir()))).toBe(false);
  });
});

describe("diagnoseClaudePlugins", () => {
  it("fails a stale-only install and plans the full repair", () => {
    const dir = staleConfigDir();
    const { checks, ok } = diagnoseClaudePlugins(readClaudePluginState(dir), "/bin/zyndiff");
    expect(ok).toBe(false);
    expect(levels(dir, "/bin/zyndiff")).toContain("fail");
    expect(checks.find((c) => c.label === "legacy plugins")!.detail).toContain("diffle-review@diffle-local v0.1.1");
    expect(checks.find((c) => c.label === "legacy MCP server")!.level).toBe("fail");
    expect(commands(dir, "/bin/zyndiff")).toEqual([
      "plugin marketplace add praneethilluru/zyndiff",
      "plugin install zyndiff-review@zyndiff-local --scope user",
      "plugin uninstall diffle-review@diffle-local",
      "plugin uninstall diffle-review-hook@diffle-local",
      "plugin marketplace remove diffle-local",
    ]);
  });

  it("only warns, and plans cleanup alone, once zyndiff-review is installed too", () => {
    const dir = staleConfigDir({ withProduct: true });
    const { ok, checks } = diagnoseClaudePlugins(readClaudePluginState(dir), "/bin/zyndiff");
    expect(ok).toBe(true);
    expect(checks.some((c) => c.level === "warn")).toBe(true);
    expect(commands(dir, "/bin/zyndiff")).toEqual([
      "plugin uninstall diffle-review@diffle-local",
      "plugin uninstall diffle-review-hook@diffle-local",
      "plugin marketplace remove diffle-local",
    ]);
  });

  it("reports a healthy install with an empty plan", () => {
    const dir = healthyConfigDir();
    expect(levels(dir, "/bin/zyndiff")).toEqual(["ok", "ok", "ok", "ok", "ok", "ok", "ok"]);
    expect(commands(dir, "/bin/zyndiff")).toEqual([]);
  });

  it("carries a custom marketplace suffix into the plan", () => {
    const dir = staleConfigDir({ marketplace: "my-diffle", hook: false });
    expect(commands(dir, "/bin/zyndiff").slice(2)).toEqual([
      "plugin uninstall diffle-review@my-diffle",
      "plugin marketplace remove my-diffle",
    ]);
  });

  it("warns when zyndiff is missing from PATH and notes a resolvable diffle", () => {
    const dir = healthyConfigDir();
    const { checks, ok } = diagnoseClaudePlugins(readClaudePluginState(dir), undefined, "/bin/diffle", true);
    expect(ok).toBe(true);
    expect(checks.find((c) => c.label.includes("`zyndiff` on PATH"))!.level).toBe("warn");
    expect(checks.find((c) => c.label.includes("`diffle` on PATH"))!.detail).toBe("/bin/diffle");
    expect(checks.find((c) => c.label === "data dir")!.detail).toContain(".diffle");
  });

  it("surfaces unreadable files as info lines rather than throwing", () => {
    const missing = join(tempDir(), "nope");
    const { checks, ok } = diagnoseClaudePlugins(readClaudePluginState(missing), "/bin/zyndiff");
    expect(ok).toBe(true);
    expect(checks.filter((c) => c.detail.startsWith("could not read"))).toHaveLength(3);
  });

  it("reports an old-slug zyndiff-local as ok and plans no repair", () => {
    const dir = healthyConfigDir();
    writeFile(join(dir, "plugins", "known_marketplaces.json"), { "zyndiff-local": { source: { source: "github", repo: "praneethilluru/diffle" } } });
    const { checks, plan } = diagnoseClaudePlugins(readClaudePluginState(dir), "/bin/zyndiff");
    expect(checks.find((c) => c.label === "marketplace source")!.level).toBe("ok");
    expect(plan).toEqual([]);
    expect(readClaudePluginState(dir).legacyMarketplaces).toEqual([]);
  });

  it("classifies a foreign zyndiff-local even when a stale settings entry is ours", () => {
    const dir = healthyConfigDir();
    writeFile(join(dir, "plugins", "known_marketplaces.json"), { "zyndiff-local": { source: { source: "github", repo: "someone/else" } } });
    writeFile(join(dir, "settings.json"), { extraKnownMarketplaces: { "zyndiff-local": { source: { source: "github", repo: "praneethilluru/diffle" } } } });
    const state = readClaudePluginState(dir);
    expect(state.marketplace).toBe("foreign");
    expect(diagnoseClaudePlugins(state, "/bin/zyndiff").checks.find((c) => c.label === "marketplace source")!.level).toBe("warn");
  });

  it("keeps someone/diffle out of the legacy marketplaces", () => {
    const dir = healthyConfigDir();
    writeFile(join(dir, "plugins", "known_marketplaces.json"), {
      "zyndiff-local": { source: { source: "github", repo: "praneethilluru/zyndiff" } },
      theirs: { source: { source: "github", repo: "someone/diffle" } },
      redirected: { source: { source: "git", url: "git@github.com:praneethilluru/diffle.git" } },
    });
    expect(readClaudePluginState(dir).legacyMarketplaces).toEqual(["redirected"]);
  });
});
