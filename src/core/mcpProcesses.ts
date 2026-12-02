// finds running `zyndiff mcp serve` processes by scanning the os process table. a registry
// wouldn't see servers started by older releases, and those are exactly the ones an update
// needs to replace. agents own the stdio pipe, so we can only stop a server — the agent
// relaunches it (with the new binary) when it reconnects.

import { basename } from "node:path";
import { samePath } from "../utils/pathWithin";
import { PRODUCT } from "./product";
import { isRetiredExecutable } from "./migration/retiredCommand";
import { isProductBinary } from "../utils/installRoot";

export interface McpProcess {
  pid: number;
  path: string; // executable path (windows) or argv[0] as launched (unix)
}

const MCP_SERVE = /\s+mcp\s+serve\s*$/i;
const UNIX_PS_LINE = /^\s*(\d+)\s+(.*?)\s+mcp\s+serve\s*$/i;
const WINDOWS_QUERY = `Get-CimInstance Win32_Process -Filter "${[PRODUCT.name, ...PRODUCT.retiredNames].map((name) => `Name='${name}.exe'`).join(' OR ')}" | Select-Object ProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress`;

interface CimRow { ProcessId: number; ExecutablePath: string | null; CommandLine: string | null; }

const isProductPath = (path: string) => isProductBinary(basename(path).replace(/^["']|["']$/g, "")) || isRetiredExecutable(path);

// `ps -Ao pid=,args=` output → mcp servers. argv[0] may contain spaces (mcpb installs), so the
// path is everything between the pid and the trailing `mcp serve`.
export function parseUnixPs(output: string): McpProcess[] {
  return output.split("\n").flatMap((line) => {
    const match = UNIX_PS_LINE.exec(line);
    if (!match || !isProductPath(match[2]!)) return [];
    return [{ pid: Number(match[1]), path: match[2]! }];
  });
}

// ConvertTo-Json output → mcp servers. powershell emits a bare object for a single row.
export function parseWindowsCim(output: string): McpProcess[] {
  if (!output.trim()) return [];
  const parsed = JSON.parse(output) as CimRow | CimRow[];
  return (Array.isArray(parsed) ? parsed : [parsed]).flatMap((row) =>
    row.ExecutablePath && row.CommandLine && MCP_SERVE.test(row.CommandLine)
      ? [{ pid: row.ProcessId, path: row.ExecutablePath }]
      : []);
}

// a bare command name was resolved through PATH, so it's the installed binary.
export function isOwnInstall(proc: McpProcess, execPath: string): boolean {
  if (!/[\\/]/.test(proc.path)) return true;
  return samePath(proc.path, execPath);
}

export function listMcpProcesses(): McpProcess[] {
  const windows = process.platform === "win32";
  const cmd = windows ? ["powershell", "-NoProfile", "-Command", WINDOWS_QUERY] : ["ps", "-Ao", "pid=,args="];
  const result = Bun.spawnSync(cmd, { stdin: "ignore", stderr: "ignore" });
  if (result.exitCode !== 0) throw new Error(`could not list processes (${cmd[0]} exited ${result.exitCode})`);
  const output = result.stdout.toString();
  return (windows ? parseWindowsCim(output) : parseUnixPs(output)).filter((proc) => proc.pid !== process.pid);
}

// running `mcp serve` processes launched from a pre-rename (diffle) binary.
export function listLegacyMcpProcesses(): McpProcess[] {
  return listMcpProcesses().filter((proc) => basename(proc.path).toLowerCase().startsWith(PRODUCT.legacyName));
}

export function stopMcpProcess(pid: number): boolean {
  try {
    process.kill(pid, "SIGTERM");
    return true;
  } catch {
    return false;
  }
}

export interface StopLegacyResult { found: number; stopped: number; failed: number; }

// a diffle (or loupe) binary serving mcp. these hold the file open, so they must stop before the
// binary is removed; agents relaunch the replacement on reconnect. never throws: a process table
// that can't be read just means nothing was stopped.
export function stopLegacyMcpServers(list = listMcpProcesses, stop = stopMcpProcess): StopLegacyResult {
  let legacy: McpProcess[] = [];
  try {
    legacy = list().filter((proc) => isRetiredExecutable(proc.path));
  } catch {
    return { found: 0, stopped: 0, failed: 0 };
  }
  const failed = legacy.filter((proc) => !stop(proc.pid)).length;
  return { found: legacy.length, stopped: legacy.length - failed, failed };
}
