import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findPwsh } from "./helpers/findPwsh";

// install.ps1 needs PowerShell 7. every wrapper mocks the release lookup and downloads and routes the
// "user PATH" through a scope file, so no test touches the network, the registry or the real home.
const pwsh = findPwsh();
if (!pwsh) console.warn("install.ps1 tests skipped: pwsh (PowerShell 7+) is not on PATH");
const root = join(import.meta.dir, "..");
const dirs: string[] = [];
setDefaultTimeout(60_000);
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

// the "zyndiff.exe" the installer downloads and then runs with --version must be a real, harmless
// executable on windows (a text file named .exe makes windows log loader errors). hostname.exe is a
// tiny system exe that exits right away; elsewhere the file is never executed, so any bytes do.
const PAYLOAD_FILE = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\Windows", "System32", "hostname.exe") : join(tmpdir(), "install-ps1-payload.bin");
if (process.platform !== "win32") writeFileSync(PAYLOAD_FILE, "zyndiff-binary");
const PAYLOAD = readFileSync(PAYLOAD_FILE);
const SUM = createHash("sha256").update(PAYLOAD).digest("hex");
const q = (text: string) => text.replaceAll("'", "''");

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "install-ps1-"));
  dirs.push(dir);
  return dir;
}

const releaseMock = (assets = ["zyndiff-windows-x64.exe", "checksums.txt"], sum = SUM) => `
function Invoke-RestMethod { [pscustomobject]@{ tag_name = 'v9.9.9'; assets = @(${assets.map((name) => `[pscustomobject]@{ name = '${name}'; browser_download_url = 'mock:${name}' }`).join(", ")}) } }
function Invoke-WebRequest {
  param([string]$Uri, [string]$OutFile, [switch]$UseBasicParsing, $ErrorAction)
  if ($Uri -eq 'mock:checksums.txt') { [IO.File]::WriteAllText($OutFile, '${sum}  zyndiff-windows-x64.exe' + [Environment]::NewLine) }
  else { Copy-Item -LiteralPath '${q(PAYLOAD_FILE)}' -Destination $OutFile -Force }
}`;

interface Scenario {
  env?: Record<string, string>;
  userPath?: string;
  mock?: string;
  before?: (dir: string) => void;
  reuse?: string; // run inside an already prepared temp dir
}

async function run(scenario: Scenario = {}): Promise<{ code: number; out: string; dir: string; userPath: string; bin: string; legacyBin: string }> {
  const dir = scenario.reuse ?? tempDir();
  const bin = join(dir, "home", ".zyndiff", "bin");
  const legacyBin = join(dir, "home", ".diffle", "bin");
  const scope = join(dir, "userpath.txt");
  if (scenario.userPath !== undefined) writeFileSync(scope, scenario.userPath.replaceAll("<legacy>", legacyBin).replaceAll("<bin>", bin).replaceAll("<dir>", dir));
  scenario.before?.(dir);
  const env: Record<string, string> = {
    PROCESSOR_ARCHITECTURE: "AMD64", ZYNDIFF_INSTALL_DIR: bin, DIFFLE_INSTALL_DIR: legacyBin, ZYNDIFF_PATH_SCOPE_FILE: scope, ...scenario.env,
  };
  const prelude = Object.entries(env).map(([key, value]) => (value === "" ? `Remove-Item Env:${key} -ErrorAction SilentlyContinue` : `$env:${key} = '${q(value.replaceAll("<dir>", dir))}'`)).join("\n");
  const wrapper = join(dir, "wrapper.ps1");
  writeFileSync(wrapper, `${prelude}\n${scenario.mock ?? releaseMock()}\n$script:Failure = $null\n$Name = 'mine'\ntry { Invoke-Expression (Get-Content -Raw -LiteralPath '${q(join(root, "install.ps1"))}') } catch { [Console]::Error.WriteLine("FAILED: " + $_.Exception.Message); exit 42 }\nif ($Name -ne 'mine') { [Console]::Error.WriteLine("CLOBBERED: Name is " + $Name); exit 43 }\n`);
  const proc = Bun.spawn([pwsh!, "-NoProfile", "-File", wrapper], { stdout: "pipe", stderr: "pipe", cwd: dir, env: { ...process.env, HOME: join(dir, "home"), USERPROFILE: join(dir, "home") } });
  const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { code: await proc.exited, out: stdout + stderr, dir, userPath: existsSync(scope) ? readFileSync(scope, "utf8") : "", bin, legacyBin };
}

const seed = (path: string, text = "x") => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, text); };

describe.skipIf(!pwsh)("install.ps1", () => {
  test("installs the zyndiff asset and prepends ~/.zyndiff/bin to the user PATH once", async () => {
    const first = await run({ userPath: "C:\\Windows;%SystemRoot%\\x" });
    expect(first.code).toBe(0);
    expect(readFileSync(join(first.bin, "zyndiff.exe")).equals(PAYLOAD)).toBe(true);
    expect(first.userPath).toBe(`${first.bin};C:\\Windows;%SystemRoot%\\x`);
    expect(first.out).not.toContain("Migrate diffle");
    expect(existsSync(first.legacyBin)).toBe(false);
  });

  test("an existing zyndiff PATH entry is not duplicated", async () => {
    const again = await run({ userPath: "<bin>;C:\\Windows" });
    expect(again.userPath).toBe(`${again.bin};C:\\Windows`);
  });

  test("a dry run changes nothing", async () => {
    const result = await run({ env: { ZYNDIFF_DRY_RUN: "1" }, userPath: "C:\\Windows" });
    expect(result.code).toBe(0);
    expect(existsSync(join(result.bin, "zyndiff.exe"))).toBe(false);
    expect(result.userPath).toBe("C:\\Windows");
  });

  test("ZYNDIFF_INSTALL_DIR wins over DIFFLE_INSTALL_DIR, which still works alone", async () => {
    const both = await run({ env: { ZYNDIFF_INSTALL_DIR: "<dir>\\a", DIFFLE_INSTALL_DIR: "<dir>\\b", ZYNDIFF_NO_MODIFY_PATH: "1" } });
    expect(existsSync(join(both.dir, "a", "zyndiff.exe"))).toBe(true);
    expect(existsSync(join(both.dir, "b", "zyndiff.exe"))).toBe(false);
    const fallback = await run({ env: { ZYNDIFF_INSTALL_DIR: "", DIFFLE_INSTALL_DIR: "<dir>\\b", DIFFLE_NO_MODIFY_PATH: "1" }, userPath: "C:\\Windows" });
    expect(existsSync(join(fallback.dir, "b", "zyndiff.exe"))).toBe(true);
    expect(fallback.userPath).toBe("C:\\Windows");
  });

  test("an existing diffle install triggers one `zyndiff --version` and leaves the diffle files to the binary", async () => {
    const result = await run({
      userPath: "<legacy>;C:\\Windows",
      before: (dir) => seed(join(dir, "home", ".diffle", "bin", "diffle.exe"), "old"),
    });
    expect(result.code).toBe(0);
    expect(result.out).toContain("existing diffle install");
    expect(result.out.match(/install migrated|'zyndiff --version' failed/g)).toHaveLength(1);
    expect(existsSync(join(result.legacyBin, "diffle.exe"))).toBe(true);
    expect(result.userPath).toBe(`${result.bin};${result.legacyBin};C:\\Windows`);
  });

  test("a custom-dir diffle install is found on the user PATH and named to the binary", async () => {
    const result = await run({
      env: { DIFFLE_INSTALL_DIR: "" },
      userPath: `${join("<dir>", "tools", "diffle-bin")};C:\\Windows`,
      before: (dir) => seed(join(dir, "tools", "diffle-bin", "diffle.exe"), "old"),
    });
    expect(result.code).toBe(0);
    expect(result.out).toContain(`migrating the diffle install in ${join(result.dir, "tools", "diffle-bin")}`);
  });

  test("--uninstall removes a custom-dir diffle install it discovered", async () => {
    const result = await run({
      env: { ZYNDIFF_UNINSTALL: "1", ZYNDIFF_NO_SETUP: "1", DIFFLE_INSTALL_DIR: "" },
      userPath: join("<dir>", "tools", "diffle-bin"),
      before: (dir) => seed(join(dir, "tools", "diffle-bin", "diffle.exe")),
    });
    expect(result.code).toBe(0);
    expect(existsSync(join(result.dir, "tools", "diffle-bin"))).toBe(false);
    expect(result.userPath).toBe("");
  });

  test("a checksum mismatch keeps the machine untouched", async () => {
    const result = await run({ mock: releaseMock(undefined, "0".repeat(64)), userPath: "C:\\Windows" });
    expect(result.code).toBe(42);
    expect(result.out).toContain("zyndiff install: checksum mismatch for zyndiff-windows-x64.exe");
    expect(existsSync(join(result.bin, "zyndiff.exe"))).toBe(false);
  });

  test("a release without the zyndiff asset names it", async () => {
    const result = await run({ mock: releaseMock(["diffle-windows-x64.exe", "checksums.txt"]) });
    expect(result.code).toBe(42);
    expect(result.out).toContain("missing required asset(s): zyndiff-windows-x64.exe");
  });

  test("each DIFFLE_* fallback in use prints one notice naming its ZYNDIFF_* replacement", async () => {
    const used = await run({ env: { ZYNDIFF_INSTALL_DIR: "", DIFFLE_INSTALL_DIR: "<dir>\\b", DIFFLE_NO_MODIFY_PATH: "1" }, userPath: "C:\\Windows" });
    expect(used.out.match(/DIFFLE_INSTALL_DIR is deprecated.*set ZYNDIFF_INSTALL_DIR instead/g)?.length).toBe(1);
    expect(used.out.match(/DIFFLE_NO_MODIFY_PATH is deprecated.*set ZYNDIFF_NO_MODIFY_PATH instead/g)?.length).toBe(1);
    expect(used.out).not.toContain("DIFFLE_DRY_RUN");
    const shadowed = await run({ env: { ZYNDIFF_INSTALL_DIR: "<dir>\\a", DIFFLE_INSTALL_DIR: "<dir>\\b", ZYNDIFF_NO_MODIFY_PATH: "1" } });
    expect(shadowed.out).not.toContain("is deprecated");
  });

  test("a user PATH stored with a trailing newline is read and compared normalized", async () => {
    const again = await run({ userPath: "C:\\Windows;<bin>\n" });
    expect(again.out).toContain("already on the user PATH");
    expect(again.userPath).toBe(`C:\\Windows;${again.bin}\n`);
    const gone = await run({
      env: { ZYNDIFF_UNINSTALL: "1", ZYNDIFF_NO_SETUP: "1" },
      userPath: "<legacy>;C:\\Windows;<bin>\r\n",
      before: (dir) => seed(join(dir, "home", ".zyndiff", "bin", "zyndiff.exe")),
    });
    expect(gone.code).toBe(0);
    expect(gone.userPath).toBe("C:\\Windows");
    expect(gone.out).not.toContain("is not on the user PATH");
  });

  test("--uninstall removes zyndiff and every diffle leftover but keeps non-empty data", async () => {
    const result = await run({
      env: { ZYNDIFF_UNINSTALL: "1", ZYNDIFF_NO_SETUP: "1" },
      userPath: "<legacy>;C:\\Windows;<bin>",
      before: (dir) => {
        seed(join(dir, "home", ".zyndiff", "bin", "zyndiff.exe"));
        seed(join(dir, "home", ".zyndiff", "state.json"), "{}");
        seed(join(dir, "home", ".diffle", "bin", "diffle.exe"));
        seed(join(dir, "home", ".diffle", "bin", ".diffle.exe.old"));
      },
    });
    expect(result.code).toBe(0);
    expect(result.userPath).toBe("C:\\Windows");
    expect(existsSync(result.bin)).toBe(false);
    expect(existsSync(join(result.dir, "home", ".diffle"))).toBe(false);
    expect(readdirSync(join(result.dir, "home", ".zyndiff"))).toEqual(["state.json"]);
  });

  test.skipIf(process.platform !== "win32")("--uninstall with a locked exe says plainly it could not remove it and names the path", async () => {
    const dir = tempDir();
    const locked = join(dir, "home", ".diffle", "bin", "diffle.exe");
    mkdirSync(join(locked, ".."), { recursive: true });
    writeFileSync(locked, readFileSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "ping.exe")));
    const holder = Bun.spawn([locked, "-n", "30", "127.0.0.1"], { stdout: "ignore", stderr: "ignore" });
    try {
      await Bun.sleep(300);
      const result = await run({ env: { ZYNDIFF_UNINSTALL: "1", ZYNDIFF_NO_SETUP: "1" }, reuse: dir });
      expect(result.code).toBe(0);
      expect(result.out).toContain(`could not remove ${locked} because it is in use`);
      expect(result.out).toContain(`delete it yourself: ${locked}`);
      expect(existsSync(locked)).toBe(true);
    } finally {
      holder.kill();
      await holder.exited;
    }
  });

  test("--uninstall deletes only installer leftovers: .zyndiff.settings and .diffle.notes survive", async () => {
    const result = await run({
      env: { ZYNDIFF_UNINSTALL: "1", ZYNDIFF_NO_SETUP: "1" },
      before: (dir) => {
        seed(join(dir, "home", ".zyndiff", "bin", "zyndiff.exe"));
        seed(join(dir, "home", ".zyndiff", "bin", ".zyndiff.settings"));
        seed(join(dir, "home", ".zyndiff", "bin", ".zyndiff.exe.old"));
        seed(join(dir, "home", ".diffle", "bin", "diffle.exe"));
        seed(join(dir, "home", ".diffle", "bin", ".diffle.notes"));
        seed(join(dir, "home", ".diffle", "bin", ".diffle.new-12-ab"));
      },
    });
    expect(result.code).toBe(0);
    expect(readdirSync(result.bin)).toEqual([".zyndiff.settings"]);
    expect(readdirSync(result.legacyBin)).toEqual([".diffle.notes"]);
  });

  test("--uninstall removes an empty data dir, and also reads DIFFLE_UNINSTALL", async () => {
    const result = await run({
      env: { ZYNDIFF_UNINSTALL: "", DIFFLE_UNINSTALL: "1", ZYNDIFF_NO_SETUP: "1" },
      before: (dir) => seed(join(dir, "home", ".zyndiff", "bin", "zyndiff.exe")),
    });
    expect(result.code).toBe(0);
    expect(existsSync(join(result.dir, "home", ".zyndiff"))).toBe(false);
  });

  test("--uninstall --dry-run removes nothing", async () => {
    const result = await run({
      env: { ZYNDIFF_UNINSTALL: "1", ZYNDIFF_DRY_RUN: "1" },
      userPath: "<bin>",
      before: (dir) => seed(join(dir, "home", ".zyndiff", "bin", "zyndiff.exe")),
    });
    expect(existsSync(join(result.bin, "zyndiff.exe"))).toBe(true);
    expect(result.userPath).toBe(result.bin);
  });
});

const COMPLETION_LINE = "if (Get-Command zyndiff -ErrorAction SilentlyContinue) { zyndiff completion --shell powershell | Out-String | Invoke-Expression }";
const BLOCK = "# >>> zyndiff >>>\n# <<< zyndiff <<<\n";
const WITH_LINE = `# >>> zyndiff >>>\n${COMPLETION_LINE}\n# <<< zyndiff <<<\n`;

describe.skipIf(!pwsh)("install.ps1 completions offer", () => {
  const profileOf = (dir: string) => join(dir, "profile.ps1");
  const win = process.platform === "win32";
  // stands in for the installed binary in the capability probe; the harness payload knows no subcommands
  const PROBES = win
    ? { ok: "@echo off\r\nexit /b 0\r\n", fail: "@echo off\r\nexit /b 1\r\n", hang: "@echo off\r\nping -n 30 127.0.0.1 >nul\r\n" }
    : { ok: "#!/bin/sh\nexit 0\n", fail: "#!/bin/sh\nexit 1\n", hang: "#!/bin/sh\nsleep 30\n" };
  const probeFile = (dir: string) => join(dir, win ? "probe.cmd" : "probe.sh");
  const prepare = (profile: string | null, probe: keyof typeof PROBES = "ok") => (dir: string) => {
    if (profile !== null) seed(profileOf(dir), profile);
    seed(probeFile(dir), PROBES[probe]);
    if (!win) chmodSync(probeFile(dir), 0o755);
  };
  const offer = (answer: string | undefined, extra: Record<string, string> = {}) => ({
    ZYNDIFF_INSTALLER_TEST: "1", ZYNDIFF_TEST_PROFILE_FILE: "<dir>/profile.ps1", ZYNDIFF_NO_SETUP: "1",
    ZYNDIFF_TEST_PROBE_EXE: win ? "<dir>\\probe.cmd" : "<dir>/probe.sh",
    ...(answer === undefined ? {} : { ZYNDIFF_TEST_COMPLETIONS_ANSWER: answer }), ...extra,
  });
  const read = (dir: string) => readFileSync(profileOf(dir), "utf8");
  const seeded = `# mine\n${BLOCK}`;

  test("yes adds the line inside an existing zyndiff block, before the end marker", async () => {
    const result = await run({ env: offer("y"), before: prepare(seeded) });
    expect(result.code).toBe(0);
    expect(read(result.dir)).toBe(`# mine\n${WITH_LINE}`);
    expect(readdirSync(result.dir).filter((name) => name.includes(".zyndiff-"))).toEqual([]);
  });

  test("yes without a zyndiff block prints the line and never writes the profile", async () => {
    const result = await run({ env: offer("y"), before: prepare("# mine\n") });
    expect(result.code).toBe(0);
    expect(result.out).toContain(COMPLETION_LINE);
    expect(read(result.dir)).toBe("# mine\n");
    const none = await run({ env: offer("y"), before: prepare(null) });
    expect(existsSync(profileOf(none.dir))).toBe(false);
  });

  test("a closing marker alone, out of order, or with trailing text authorizes no insert", async () => {
    for (const text of ["# mine\n# <<< zyndiff <<<\n", "# <<< zyndiff <<<\nx\n# >>> zyndiff >>>\n", "# >>> zyndiff >>>\n# <<< zyndiff <<< extra\n", "# >>> zyndiff >>> extra\n# <<< zyndiff <<<\n"]) {
      const result = await run({ env: offer("y"), before: prepare(text) });
      expect(read(result.dir)).toBe(text);
      expect(result.out).toContain(COMPLETION_LINE);
    }
  });

  test("a completion line outside the block does not count as already wired", async () => {
    const text = `${COMPLETION_LINE}\n${BLOCK}`;
    const result = await run({ env: offer("y"), before: prepare(text) });
    expect(read(result.dir)).toBe(`${COMPLETION_LINE}\n${WITH_LINE}`);
  });

  test("a commented-out completion line inside the block does not count as wired", async () => {
    const text = "# >>> zyndiff >>>\n# zyndiff completion --shell powershell\n# <<< zyndiff <<<\n";
    const result = await run({ env: offer("y"), before: prepare(text) });
    expect(read(result.dir)).toBe(`# >>> zyndiff >>>\n# zyndiff completion --shell powershell\n${COMPLETION_LINE}\n# <<< zyndiff <<<\n`);
  });

  test("a profile whose last line has no newline keeps it that way", async () => {
    const result = await run({ env: offer("y"), before: prepare(`${BLOCK}$x = 1`) });
    expect(read(result.dir)).toBe(`${WITH_LINE}$x = 1`);
  });

  test("rerunning does not duplicate the line", async () => {
    const first = await run({ env: offer("y"), before: prepare(seeded) });
    await run({ env: offer("y"), reuse: first.dir });
    expect(read(first.dir).split("completion --shell powershell").length).toBe(2);
  });

  test("a crlf profile keeps its line endings through add and uninstall", async () => {
    const crlf = "# keep\r\n# >>> zyndiff >>>\r\n# <<< zyndiff <<<\r\n";
    const first = await run({ env: offer("y"), before: prepare(crlf) });
    expect(read(first.dir)).toBe(`# keep\r\n# >>> zyndiff >>>\r\n${COMPLETION_LINE}\r\n# <<< zyndiff <<<\r\n`);
    const gone = await run({ env: offer(undefined, { ZYNDIFF_UNINSTALL: "1" }), reuse: first.dir });
    expect(gone.code).toBe(0);
    expect(read(first.dir)).toBe(crlf);
  });

  test("uninstall removes the line only from inside the owned block", async () => {
    const text = `${COMPLETION_LINE}\n# mine\n${WITH_LINE}`;
    const result = await run({ env: offer(undefined, { ZYNDIFF_UNINSTALL: "1" }), before: prepare(text) });
    expect(result.code).toBe(0);
    expect(read(result.dir)).toBe(`${COMPLETION_LINE}\n# mine\n${BLOCK}`);
    expect(readdirSync(result.dir).filter((name) => name.includes(".zyndiff-"))).toEqual([]);
  });

  test("uninstall leaves a profile without a block alone", async () => {
    const result = await run({ env: offer(undefined, { ZYNDIFF_UNINSTALL: "1" }), before: prepare(`${COMPLETION_LINE}\n`) });
    expect(read(result.dir)).toBe(`${COMPLETION_LINE}\n`);
  });

  test("no and the default answer add nothing", async () => {
    const no = await run({ env: offer("n"), before: prepare(seeded) });
    expect(read(no.dir)).toBe(seeded);
    const blank = await run({ env: offer(" "), before: prepare(seeded) });
    expect(read(blank.dir)).toBe(seeded);
  });

  test("ZYNDIFF_NO_COMPLETIONS skips the offer", async () => {
    const result = await run({ env: offer("y", { ZYNDIFF_NO_COMPLETIONS: "1" }), before: prepare(seeded) });
    expect(result.out).not.toContain("Completions");
    expect(read(result.dir)).toBe(seeded);
  });

  test("a non-interactive run skips the offer", async () => {
    const result = await run({ env: offer(undefined), before: prepare(seeded) });
    expect(result.code).toBe(0);
    expect(result.out).not.toContain("Completions");
    expect(read(result.dir)).toBe(seeded);
  });

  test("a dry run skips the offer", async () => {
    const result = await run({ env: offer("y", { ZYNDIFF_DRY_RUN: "1" }), before: prepare(seeded) });
    expect(result.out).not.toContain("Completions");
  });

  test("a failing or hanging probe skips the offer", async () => {
    const failed = await run({ env: offer("y"), before: prepare(seeded, "fail") });
    expect(failed.out).not.toContain("Completions");
    expect(read(failed.dir)).toBe(seeded);
    const started = Date.now();
    const hung = await run({ env: offer("y", { ZYNDIFF_TEST_PROBE_TIMEOUT: "1" }), before: prepare(seeded, "hang") });
    expect(hung.code).toBe(0);
    expect(Date.now() - started).toBeLessThan(25_000);
    expect(hung.out).toContain("did not answer");
    expect(hung.out).not.toContain("Completions");
    expect(read(hung.dir)).toBe(seeded);
  });

  test("the test seams are ignored unless ZYNDIFF_INSTALLER_TEST=1", async () => {
    const result = await run({ env: offer("y", { ZYNDIFF_INSTALLER_TEST: "" }), before: prepare(seeded) });
    expect(result.out).not.toContain("Completions");
    expect(read(result.dir)).toBe(seeded);
  });
});

// windows powershell 5.1 gets the requirement message and installs nothing
const winPowerShell = process.platform === "win32" ? Bun.which("powershell") : null;

describe.skipIf(!winPowerShell)("install.ps1 under windows powershell 5.1", () => {
  test("prints the pwsh 7 requirement and installs nothing", async () => {
    const dir = tempDir();
    const home = join(dir, "home");
    const bin = join(home, ".zyndiff", "bin");
    const scope = join(dir, "userpath.txt");
    mkdirSync(home, { recursive: true });
    const script = join(dir, "run.ps1");
    writeFileSync(script, `Invoke-Expression (Get-Content -Raw -LiteralPath '${q(join(root, "install.ps1"))}')\n`);
    const env = { ...process.env, HOME: home, USERPROFILE: home, ZYNDIFF_INSTALL_DIR: bin, ZYNDIFF_PATH_SCOPE_FILE: scope };
    const proc = Bun.spawn([winPowerShell!, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script], { stdout: "pipe", stderr: "pipe", cwd: dir, env });
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    const code = await proc.exited;
    const out = stdout + stderr;
    expect(code).not.toBe(0);
    expect(out).toContain("zyndiff needs PowerShell 7 or later");
    expect(out).toContain("PowerShell 7 or newer is required");
    expect(out).toContain("winget install --id Microsoft.PowerShell --source winget");
    expect(out).toContain('pwsh -NoProfile -c "irm https://zyndiff.dev/install.ps1 | iex"');
    expect(existsSync(bin)).toBe(false);
    expect(existsSync(scope)).toBe(false);
    expect(existsSync(join(home, '.zyndiff'))).toBe(false);
  });
});
