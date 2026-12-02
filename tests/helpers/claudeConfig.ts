// temp-dir fixtures for the Claude Code plugin registry, plus a fake `claude` executable.

import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const dirs: string[] = [];

export function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "zyndiff-claude-"));
  dirs.push(dir);
  return dir;
}

export function cleanupTempDirs(): void {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export function writeFile(path: string, body: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof body === "string" ? body : JSON.stringify(body, null, 2));
}

const githubSource = (repo: string) => ({ source: { source: "github", repo } });

export interface StaleOptions { marketplace?: string; hook?: boolean; withProduct?: boolean; }

// mirrors a real stale install: both legacy plugins, the legacy marketplace, the enabled flag,
// and the cached plugin's .mcp.json still launching `diffle`.
export function staleConfigDir(opts: StaleOptions = {}): string {
  const { marketplace = "diffle-local", hook = true, withProduct = false } = opts;
  const dir = tempDir();
  const cache = (name: string, version: string) => join(dir, "plugins", "cache", marketplace, name, version);
  const plugins: Record<string, unknown> = {
    [`diffle-review@${marketplace}`]: [{ version: "0.1.1", scope: "user", installPath: cache("diffle-review", "0.1.1") }],
  };
  if (hook) plugins[`diffle-review-hook@${marketplace}`] = [{ version: "0.1.0", scope: "user", installPath: cache("diffle-review-hook", "0.1.0") }];
  if (withProduct) plugins["zyndiff-review@zyndiff-local"] = [{ version: "0.2.0", scope: "user", installPath: cache("zyndiff-review", "0.2.0") }];

  writeFile(join(dir, "plugins", "installed_plugins.json"), { version: 1, plugins });
  writeFile(join(dir, "plugins", "known_marketplaces.json"), {
    [marketplace]: { ...githubSource("praneethilluru/diffle"), installLocation: join(dir, "plugins", "marketplaces", marketplace), lastUpdated: "2026-01-01T00:00:00.000Z" },
  });
  writeFile(join(dir, "settings.json"), {
    enabledPlugins: { [`diffle-review@${marketplace}`]: true, ...(withProduct ? { "zyndiff-review@zyndiff-local": true } : {}) },
    extraKnownMarketplaces: { [marketplace]: githubSource("praneethilluru/diffle") },
  });
  writeFile(join(cache("diffle-review", "0.1.1"), ".mcp.json"), { mcpServers: { diffle: { command: "diffle", args: ["mcp", "serve"] } } });
  return dir;
}

export function healthyConfigDir(): string {
  const dir = tempDir();
  writeFile(join(dir, "plugins", "installed_plugins.json"), {
    version: 1,
    plugins: { "zyndiff-review@zyndiff-local": [{ version: "0.2.0", scope: "user", installPath: join(dir, "plugins", "cache", "zyndiff-local", "zyndiff-review", "0.2.0") }] },
  });
  writeFile(join(dir, "plugins", "known_marketplaces.json"), {
    "zyndiff-local": { ...githubSource("praneethilluru/zyndiff"), installLocation: join(dir, "plugins", "marketplaces", "zyndiff-local"), lastUpdated: "2026-01-01T00:00:00.000Z" },
  });
  writeFile(join(dir, "settings.json"), { enabledPlugins: { "zyndiff-review@zyndiff-local": true } });
  return dir;
}

// a `claude` shim first on PATH: logs its argv, exits with `code`. never touches a real config.
export function fakeClaude(exitCode = 0): { binDir: string; log: string } {
  const binDir = tempDir();
  const log = join(binDir, "calls.txt");
  if (process.platform === "win32") {
    writeFile(join(binDir, "claude.cmd"), `@echo off\r\necho %*>>"${log}"\r\nexit /b ${exitCode}\r\n`);
  } else {
    const script = join(binDir, "claude");
    writeFile(script, `#!/bin/sh\necho "$@" >> "${log}"\nexit ${exitCode}\n`);
    chmodSync(script, 0o755);
  }
  return { binDir, log };
}
