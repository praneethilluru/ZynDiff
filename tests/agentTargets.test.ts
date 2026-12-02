import { afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { installedBinaryPath } from "../src/core/installedBinary";
import { type AgentEnv, agentTargets, isDetected, isRegistered, MCP_SERVER_NAME, serverCommand } from "../src/core/agentTargets";
import { PRODUCT, repositorySlug } from "../src/core/product";
import { cleanupTempDirs, tempDir } from "./helpers/claudeConfig";

afterEach(cleanupTempDirs);

const linux = (home: string, env: AgentEnv["env"] = {}): AgentEnv => ({ home, platform: "linux", env });
const byId = (env: AgentEnv, id: string) => agentTargets(env).find((t) => t.id === id)!;
const mcpPath = (env: AgentEnv, id: string) => {
  const { integration } = byId(env, id);
  if (integration.kind !== "mcp-config") throw new Error("not mcp-config");
  return integration.path;
};

test("registry ids in order", () => {
  expect(agentTargets(linux("/h")).map((t) => t.id)).toEqual(
    ["claude", "codex", "cursor", "gemini", "vscode", "windsurf", "opencode", "zed", "copilot"],
  );
  expect(MCP_SERVER_NAME).toBe(PRODUCT.name);
});

test("plugin argv comes from PRODUCT", () => {
  const ref = `${PRODUCT.plugin.name}@${PRODUCT.plugin.marketplace}`;
  const marketplaceRemove = ["plugin", "marketplace", "remove", PRODUCT.plugin.marketplace];
  const claude = byId(linux("/h"), "claude");
  const codex = byId(linux("/h"), "codex");
  expect(claude.integration).toEqual({
    kind: "plugin", cli: "claude",
    install: [["plugin", "marketplace", "add", repositorySlug()], ["plugin", "install", ref, "--scope", "user"]],
    remove: [["plugin", "uninstall", ref, "--scope", "user"], marketplaceRemove],
    registry: join("/h", ".claude", "plugins", "installed_plugins.json"),
    marketplaceSources: [join("/h", ".claude", "plugins", "known_marketplaces.json"), join("/h", ".claude", "settings.json")],
  });
  expect(codex.integration).toEqual({
    kind: "plugin", cli: "codex",
    install: [["plugin", "marketplace", "add", repositorySlug()], ["plugin", "add", ref]],
    remove: [["plugin", "remove", ref], marketplaceRemove],
    registry: join("/h", ".codex", "config.toml"),
    marketplaceSources: [join("/h", ".codex", "config.toml")],
  });
  expect(claude.configDir).toBe(join("/h", ".claude"));
  expect(codex.binary).toBe("codex");
});

test("home-relative config paths and entries", () => {
  const env = linux("/h");
  expect(mcpPath(env, "cursor")).toBe(join("/h", ".cursor", "mcp.json"));
  expect(mcpPath(env, "gemini")).toBe(join("/h", ".gemini", "settings.json"));
  expect(mcpPath(env, "windsurf")).toBe(join("/h", ".codeium", "windsurf", "mcp_config.json"));
  expect(mcpPath(env, "copilot")).toBe(join("/h", ".copilot", "mcp-config.json"));
  expect(byId(env, "copilot").integration).toMatchObject({
    key: "mcpServers", entry: { type: "local", command: PRODUCT.name, args: ["mcp", "serve"], tools: ["*"] },
  });
});

test("vscode and zed paths per platform", () => {
  const win: AgentEnv = { home: "C:\\u", platform: "win32", env: { APPDATA: "C:\\roam" } };
  const mac: AgentEnv = { home: "/Users/u", platform: "darwin", env: {} };
  expect(mcpPath(win, "vscode")).toBe(join("C:\\roam", "Code", "User", "mcp.json"));
  expect(mcpPath(win, "zed")).toBe(join("C:\\roam", "Zed", "settings.json"));
  expect(mcpPath(mac, "vscode")).toBe(join("/Users/u", "Library", "Application Support", "Code", "User", "mcp.json"));
  expect(mcpPath(mac, "zed")).toBe(join("/Users/u", ".config", "zed", "settings.json"));
  expect(mcpPath(linux("/h"), "vscode")).toBe(join("/h", ".config", "Code", "User", "mcp.json"));
  expect(byId(linux("/h"), "vscode").integration).toMatchObject({
    key: "servers", entry: { type: "stdio", command: PRODUCT.name, args: ["mcp", "serve"] },
  });
});

test("XDG_CONFIG_HOME overrides ~/.config", () => {
  const env = linux("/h", { XDG_CONFIG_HOME: "/xdg" });
  expect(mcpPath(env, "zed")).toBe(join("/xdg", "zed", "settings.json"));
  expect(mcpPath(env, "vscode")).toBe(join("/xdg", "Code", "User", "mcp.json"));
  expect(mcpPath(env, "opencode")).toBe(join("/xdg", "opencode", "opencode.json"));
  expect(byId(env, "opencode").configDir).toBe(join("/xdg", "opencode"));
});

test("opencode prefers an existing opencode.jsonc", () => {
  const xdg = tempDir();
  mkdirSync(join(xdg, "opencode"));
  const env = linux("/h", { XDG_CONFIG_HOME: xdg });
  expect(mcpPath(env, "opencode")).toBe(join(xdg, "opencode", "opencode.json"));
  writeFileSync(join(xdg, "opencode", "opencode.jsonc"), "{}");
  expect(mcpPath(env, "opencode")).toBe(join(xdg, "opencode", "opencode.jsonc"));
  expect(byId(env, "opencode").integration).toMatchObject({
    key: "mcp", entry: { type: "local", command: [PRODUCT.name, "mcp", "serve"], enabled: true },
  });
});

test("isDetected uses binary or config dir", () => {
  const target = byId(linux("/h"), "cursor");
  const none = () => null;
  expect(isDetected(target, none, () => false)).toBe(false);
  expect(isDetected(target, (bin) => (bin === "cursor" ? "/bin/cursor" : null), () => false)).toBe(true);
  expect(isDetected(target, none, (p) => p === target.configDir)).toBe(true);
});

test("isRegistered reads plugin registries and mcp configs", () => {
  const home = tempDir();
  const env = linux(home);
  const ref = `"${PRODUCT.plugin.name}@${PRODUCT.plugin.marketplace}"`;
  for (const id of ["claude", "codex", "cursor", "zed"]) expect(isRegistered(byId(env, id))).toBe(false);

  const claude = byId(env, "claude").integration;
  const codex = byId(env, "codex").integration;
  if (claude.kind !== "plugin" || codex.kind !== "plugin") throw new Error("expected plugins");
  mkdirSync(join(home, ".claude", "plugins"), { recursive: true });
  writeFileSync(claude.registry, JSON.stringify({ plugins: { [JSON.parse(ref)]: [] } }));
  mkdirSync(join(home, ".codex"), { recursive: true });
  writeFileSync(codex.registry, `[plugins.${ref}]\nenabled = true\n`);
  mkdirSync(join(home, ".cursor"), { recursive: true });
  writeFileSync(mcpPath(env, "cursor"), JSON.stringify({ mcpServers: { [MCP_SERVER_NAME]: {} } }));
  mkdirSync(join(home, ".config", "zed"), { recursive: true });
  writeFileSync(mcpPath(env, "zed"), `// comments\n{ "context_servers": { "${MCP_SERVER_NAME}": {} } }`);
  for (const id of ["claude", "codex", "cursor", "zed"]) expect(isRegistered(byId(env, id))).toBe(true);
});

test("a leftover marketplace alone still counts as registered", () => {
  const home = tempDir();
  const codex = byId(linux(home), "codex");
  if (codex.integration.kind !== "plugin") throw new Error("expected plugin");
  mkdirSync(join(home, ".codex"), { recursive: true });
  writeFileSync(codex.integration.registry, `[marketplaces.${PRODUCT.plugin.marketplace}]\nsource = "https://github.com/${repositorySlug()}"\n`);
  expect(isRegistered(codex)).toBe(true);
});

test("plugin registries follow CLAUDE_CONFIG_DIR and CODEX_HOME", () => {
  const env = linux("/h", { CLAUDE_CONFIG_DIR: "/cc", CODEX_HOME: "/cx" });
  const registryOf = (id: string) => {
    const { integration } = byId(env, id);
    if (integration.kind !== "plugin") throw new Error("expected plugin");
    return integration.registry;
  };
  expect(registryOf("claude")).toBe(join("/cc", "plugins", "installed_plugins.json"));
  expect(registryOf("codex")).toBe(join("/cx", "config.toml"));
});

test("serverCommand pins the installed binary and falls back to the bare name", () => {
  expect(serverCommand("/home/u/.zyndiff/bin/zyndiff")).toBe("/home/u/.zyndiff/bin/zyndiff");
  expect(serverCommand("C:/Users/u/.zyndiff/bin/ZynDiff.exe")).toBe("C:/Users/u/.zyndiff/bin/ZynDiff.exe");
  expect(serverCommand("/usr/local/bin/bun")).toBe(PRODUCT.name);
});

test("the transition binary pins the installed zyndiff path, never its own exe or a bare name", () => {
  expect(serverCommand("/home/u/.diffle/bin/diffle", "/home/u", "linux")).toBe(join("/home/u", ".zyndiff", "bin", "zyndiff"));
  expect(serverCommand("C:/Users/u/.diffle/bin/diffle.exe", "C:/Users/u", "win32")).toBe(join("C:/Users/u", ".zyndiff", "bin", "zyndiff.exe"));
  expect(installedBinaryPath("/home/u", "darwin")).toBe(join("/home/u", ".zyndiff", "bin", "zyndiff"));
});

test("mcp entries launch the injected command", () => {
  const env = { ...linux("/h"), command: "/opt/zyndiff/bin/zyndiff" };
  const entryOf = (id: string) => {
    const { integration } = byId(env, id);
    if (integration.kind !== "mcp-config") throw new Error("not mcp-config");
    return integration.entry;
  };
  expect(entryOf("cursor")).toEqual({ command: "/opt/zyndiff/bin/zyndiff", args: ["mcp", "serve"] });
  expect(entryOf("opencode").command).toEqual(["/opt/zyndiff/bin/zyndiff", "mcp", "serve"]);
});
