import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { installedBinaryPath } from "../src/core/installedBinary";
import { readUserState } from "../src/core/userState";
import { isLeftover } from "../src/core/migration/installDirCopy";
import { installZynDiffBinary, migrateInstallDir, removeDiffleInstall, type InstallDirDeps } from "../src/core/migration/installDir";
import { swapBlocks } from "../src/core/migration/installDirRc";
import { swapPathEntry, userPathHas, type UserPathStore } from "../src/core/migration/installDirWinPath";

let home = "";
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "install-dir-")); });
afterEach(() => rmSync(home, { recursive: true, force: true }));

const BINARY = "binary-bytes";
const OLD_BLOCK = (dir: string) => ["# >>> diffle >>>", `export PATH="${dir}:$PATH"`, "# <<< diffle <<<"];
const read = (path: string) => readFileSync(path, "utf8");
const write = (path: string, text: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
const legacyBin = (platform: NodeJS.Platform = "linux") => join(home, ".diffle", "bin", platform === "win32" ? "diffle.exe" : "diffle");

function memoryStore(initial: string): UserPathStore & { value: string } {
  const store = { value: initial, read: () => store.value, write: (v: string) => { store.value = v; } };
  return store;
}

function setup(overrides: Partial<InstallDirDeps> = {}) {
  const logs: string[] = [];
  const stops: number[] = [];
  // the zyndiff bin dir is reachable unless a test says otherwise. only persistent sources count, so each
  // PATH entry a test names is written as a hand-written ~/.profile line; the inherited PATH itself is
  // set too, to prove it is ignored
  const env = { PATH: join(home, ".zyndiff", "bin"), ...overrides.env };
  const entries = (env.PATH ?? "").split(delimiter).filter((entry) => entry && entry !== "/usr/bin");
  const profile = join(overrides.home ?? home, ".profile");
  if (entries.length > 0) write(profile, `${existsSync(profile) ? read(profile) : ""}${entries.map((entry) => `export PATH="${entry}:$PATH"`).join("\n")}\n`);
  const deps: Partial<InstallDirDeps> = {
    home, platform: "linux", execPath: legacyBin(), pathStore: memoryStore(""),
    stopServers: () => stops.push(1), log: (line) => logs.push(line), ...overrides, env,
  };
  return { logs, stops, run: () => migrateInstallDir(deps) };
}

const installLegacy = (platform: NodeJS.Platform = "linux") => { write(legacyBin(platform), BINARY); chmodSync(legacyBin(platform), 0o755); };

describe("install dir migration from the diffle binary", () => {
  test("copies itself to ~/.zyndiff/bin, swaps the rc block and removes ~/.diffle", () => {
    installLegacy();
    const rc = join(home, ".zshrc");
    const before = ["# my stuff", "alias ll='ls -l'", "", ...OLD_BLOCK(join(home, ".diffle", "bin")), ""].join("\n");
    write(rc, before);
    const { run, stops, logs } = setup();
    run();

    const installed = join(home, ".zyndiff", "bin", "zyndiff");
    expect(readFileSync(installed, "utf8")).toBe(BINARY);
    if (process.platform !== "win32") expect(statSync(installed).mode & 0o111).not.toBe(0);
    expect(existsSync(join(home, ".diffle"))).toBe(false);
    expect(stops).toEqual([1]);
    expect(readFileSync(rc, "utf8")).toBe(["# my stuff", "alias ll='ls -l'", "", "# >>> zyndiff >>>", `export PATH="${join(home, ".zyndiff", "bin")}:$PATH"`, "# <<< zyndiff <<<", ""].join("\n"));
    const backups = readdirSync(home).filter((name) => name.startsWith(".zshrc."));
    expect(backups).toHaveLength(1);
    expect(backups[0]).toMatch(/^\.zshrc\.zyndiff\.bak-\d{8}-\d{6}$/);
    expect(readFileSync(join(home, backups[0]!), "utf8")).toBe(before);
    expect(logs.length).toBeGreaterThanOrEqual(3);
    expect(logs.every((line) => line.startsWith("[zyndiff]"))).toBe(true);
  });

  test("the old installer's rc backups are kept under the zyndiff name", () => {
    installLegacy();
    write(join(home, ".zshrc"), OLD_BLOCK(join(home, ".diffle", "bin")).join("\n"));
    write(join(home, ".zshrc.diffle.bak-20260101-101010"), "backup");
    setup().run();
    expect(readFileSync(join(home, ".zshrc.zyndiff.bak-20260101-101010"), "utf8")).toBe("backup");
    expect(readdirSync(home).some((name) => name.includes("diffle"))).toBe(false);
  });

  test("a second run does nothing", () => {
    installLegacy();
    write(join(home, ".bashrc"), OLD_BLOCK(join(home, ".diffle", "bin")).join("\n") + "\n");
    setup().run();
    const rcAfterFirst = readFileSync(join(home, ".bashrc"), "utf8");
    const again = setup({ execPath: join(home, ".zyndiff", "bin", "zyndiff") });
    expect(again.run()).toBe("");
    expect(again.logs).toEqual([]);
    expect(again.stops).toEqual([]);
    expect(readFileSync(join(home, ".bashrc"), "utf8")).toBe(rcAfterFirst);
  });

  test("keeps ~/.diffle while it holds anything but bin", () => {
    installLegacy();
    write(join(home, ".diffle", "state.json"), "{}");
    setup().run();
    expect(existsSync(join(home, ".diffle", "bin"))).toBe(false);
    expect(readFileSync(join(home, ".diffle", "state.json"), "utf8")).toBe("{}");
  });

  test("a hand-added PATH entry is not edited; one line says what to change", () => {
    installLegacy();
    const rc = join(home, ".zshrc");
    write(rc, `export PATH="${join(home, ".diffle", "bin")}:$PATH"\n`);
    const { run, logs } = setup({ env: { PATH: "/usr/bin" } });
    run();
    expect(readFileSync(rc, "utf8")).toBe(`export PATH="${join(home, ".diffle", "bin")}:$PATH"\n`);
    expect(readdirSync(home).filter((name) => name.includes(".bak-"))).toEqual([]);
    expect(logs.filter((line) => line.includes("replace"))).toHaveLength(1);
    expect(existsSync(join(home, ".zyndiff", "bin", "zyndiff"))).toBe(true);
    // neither command may be left unreachable: the diffle binary stays until the user fixes PATH
    expect(existsSync(legacyBin())).toBe(true);
    run();
    expect(logs.filter((line) => line.includes("replace"))).toHaveLength(2);
  });

  test("a hand-added entry that already points at the zyndiff dir lets the cleanup proceed", () => {
    installLegacy();
    setup({ env: { PATH: `/usr/bin${delimiter}${join(home, ".zyndiff", "bin")}` } }).run();
    expect(existsSync(join(home, ".diffle"))).toBe(false);
  });

  test("ZYNDIFF_NO_MODIFY_PATH leaves every profile alone", () => {
    installLegacy();
    const rc = join(home, ".zshrc");
    write(rc, OLD_BLOCK("x").join("\n"));
    setup({ env: { ZYNDIFF_NO_MODIFY_PATH: "1", PATH: "/usr/bin" } }).run();
    expect(readFileSync(rc, "utf8")).toBe(OLD_BLOCK("x").join("\n"));
    expect(existsSync(legacyBin())).toBe(true);
  });

  test("DIFFLE_INSTALL_DIR names the legacy dir and ZYNDIFF_INSTALL_DIR the new one", () => {
    const custom = join(home, "tools", "old");
    const target = join(home, "tools", "new");
    write(join(custom, "diffle"), BINARY);
    setup({ env: { DIFFLE_INSTALL_DIR: custom, ZYNDIFF_INSTALL_DIR: target, PATH: target }, execPath: join(custom, "diffle") }).run();
    expect(readFileSync(join(target, "zyndiff"), "utf8")).toBe(BINARY);
    expect(existsSync(custom)).toBe(false);
  });

  test("ZYNDIFF_INSTALL_DIR alone sets the destination the agent step also uses", () => {
    installLegacy();
    const target = join(home, "elsewhere");
    setup({ env: { ZYNDIFF_INSTALL_DIR: target, PATH: target } }).run();
    expect(existsSync(join(target, "zyndiff"))).toBe(true);
    expect(installedBinaryPath(home, "linux", { ZYNDIFF_INSTALL_DIR: target })).toBe(join(target, "zyndiff"));
    expect(installedBinaryPath(home, "linux", { DIFFLE_INSTALL_DIR: target })).toBe(join(target, "zyndiff"));
    expect(installedBinaryPath(home, "linux", {})).toBe(join(home, ".zyndiff", "bin", "zyndiff"));
  });

  test("a symlinked home still counts as the diffle install dir", () => {
    const real = join(home, "real-home");
    const linked = join(home, "linked-home");
    mkdirSync(real);
    symlinkSync(real, linked, "junction");
    write(join(real, ".diffle", "bin", "diffle"), BINARY);
    const { run, logs } = setup({ home: linked, execPath: join(real, ".diffle", "bin", "diffle"), env: { PATH: join(linked, ".zyndiff", "bin") } });
    run();
    expect(readFileSync(join(real, ".zyndiff", "bin", "zyndiff"), "utf8")).toBe(BINARY);
    expect(existsSync(join(real, ".diffle"))).toBe(false);
    expect(logs.length).toBeGreaterThan(0);
  });

  test("the old installer's backup and ours with the same stamp do not collide", () => {
    installLegacy();
    write(join(home, ".zshrc"), OLD_BLOCK(join(home, ".diffle", "bin")).join("\n"));
    write(join(home, ".zshrc.diffle.bak-20260101-101010"), "old backup");
    write(join(home, ".zshrc.zyndiff.bak-20260101-101010"), "taken");
    setup().run();
    expect(readFileSync(join(home, ".zshrc.zyndiff.bak-20260101-101010-1"), "utf8")).toBe("old backup");
    expect(readdirSync(home).some((name) => name.includes("diffle"))).toBe(false);
  });

  test("a custom-dir 0.28.x install updated without the env var is found from the executable itself", () => {
    const custom = join(home, "tools", "diffle-bin");
    write(join(custom, "diffle"), BINARY);
    const rc = join(home, ".zshrc");
    write(rc, OLD_BLOCK(custom).join("\n"));
    const { run } = setup({ execPath: join(custom, "diffle") });
    run();
    expect(readFileSync(join(home, ".zyndiff", "bin", "zyndiff"), "utf8")).toBe(BINARY);
    expect(existsSync(custom)).toBe(false);
    expect(readFileSync(rc, "utf8")).toBe(["# >>> zyndiff >>>", `export PATH="${join(home, ".zyndiff", "bin")}:$PATH"`, "# <<< zyndiff <<<"].join("\n"));
  });

  test("the binary is installed in phase one, before the diffle one is touched", () => {
    installLegacy();
    write(join(home, ".zshrc"), OLD_BLOCK(join(home, ".diffle", "bin")).join("\n"));
    const { logs } = setup();
    installZynDiffBinary({ home, platform: "linux", execPath: legacyBin(), env: { PATH: "" }, stopServers: () => {}, log: (line) => logs.push(line) });
    expect(existsSync(join(home, ".zyndiff", "bin", "zyndiff"))).toBe(true);
    expect(existsSync(legacyBin())).toBe(true);
    expect(read(join(home, ".zshrc"))).toContain("# >>> diffle >>>");
  });

  test("an rc block pointing at some other dir is not ours to rewrite: the diffle binary stays", () => {
    installLegacy();
    const rc = join(home, ".zshrc");
    write(rc, OLD_BLOCK(join(home, "elsewhere", "bin")).join("\n"));
    setup({ env: { PATH: "/usr/bin" } }).run();
    expect(read(rc)).toBe(OLD_BLOCK(join(home, "elsewhere", "bin")).join("\n"));
    expect(existsSync(legacyBin())).toBe(true);
  });

  test("an rc block written through a symlinked home is matched by filesystem equivalence", () => {
    const real = join(home, "real-home");
    const linked = join(home, "linked-home");
    mkdirSync(real);
    try { symlinkSync(real, linked, "junction"); } catch { return; } // symlinks not permitted here; posix CI covers it
    write(join(real, ".diffle", "bin", "diffle"), BINARY);
    write(join(real, ".zshrc"), OLD_BLOCK(join(linked, ".diffle", "bin")).join("\n"));
    setup({ home: real, execPath: join(real, ".diffle", "bin", "diffle"), env: { PATH: "/usr/bin" } }).run();
    expect(read(join(real, ".zshrc"))).toBe(["# >>> zyndiff >>>", `export PATH="${join(real, ".zyndiff", "bin")}:$PATH"`, "# <<< zyndiff <<<"].join("\n"));
    expect(existsSync(join(real, ".diffle"))).toBe(false);
  });

  test("an existing zyndiff block for another dir does not license dropping the diffle block", () => {
    installLegacy();
    const rc = join(home, ".zshrc");
    const text = [...OLD_BLOCK(join(home, ".diffle", "bin")), "# >>> zyndiff >>>", 'export PATH="/somewhere/else:$PATH"', "# <<< zyndiff <<<"].join("\n");
    write(rc, text);
    setup({ env: { PATH: "/usr/bin" } }).run();
    expect(read(rc)).toBe(text);
    expect(existsSync(legacyBin())).toBe(true);
  });

  test("an agent config the agent step could not rewrite (jsonc) keeps the diffle binary", () => {
    installLegacy();
    write(join(home, ".cursor", "mcp.json"), `{\n  // my servers\n  "mcpServers": { "diffle": { "command": "${join(home, ".diffle", "bin", "diffle").replaceAll("\\", "\\\\")}", "args": ["mcp", "serve"] } }\n}\n`);
    write(join(home, ".zshrc"), OLD_BLOCK(join(home, ".diffle", "bin")).join("\n"));
    const { run, logs } = setup();
    run();
    expect(existsSync(legacyBin())).toBe(true);
    expect(logs.filter((line) => line.includes("doctor --fix"))).toHaveLength(1);
    expect(existsSync(join(home, ".zyndiff", "bin", "zyndiff"))).toBe(true);
  });

  test("an mcpb server executable never triggers the migration or becomes the destination", () => {
    installLegacy();
    const mcpb = join(home, "extensions", "zyndiff", "server", "zyndiff-mcp");
    write(mcpb, BINARY);
    const { run, logs, stops } = setup({ execPath: mcpb });
    expect(run()).toBe("");
    expect(logs).toEqual([]);
    expect(stops).toEqual([]);
    expect(existsSync(legacyBin())).toBe(true);
    expect(existsSync(join(home, ".zyndiff"))).toBe(false);
  });

  test("a zyndiff binary run from outside the install dir is not the install", () => {
    installLegacy();
    const stray = join(home, "downloads", "zyndiff");
    write(stray, BINARY);
    expect(setup({ execPath: stray }).run()).toBe("");
    expect(existsSync(legacyBin())).toBe(true);
  });

  test("a stale file at the destination keeps the diffle binary", () => {
    installLegacy();
    write(join(home, ".zyndiff", "bin", "zyndiff"), "stale older build");
    const { logs } = setup();
    expect(() => removeDiffleInstall({ home, platform: "linux", execPath: legacyBin(), env: { PATH: join(home, ".zyndiff", "bin") }, log: (line) => logs.push(line) })).toThrow("does not match the running binary");
    expect(existsSync(legacyBin())).toBe(true);
  });

  test("a zyndiff run is pointed at a custom diffle dir by ZYNDIFF_LEGACY_INSTALL_DIR", () => {
    const custom = join(home, "tools", "diffle-bin");
    write(join(custom, "diffle"), BINARY);
    write(join(home, ".zyndiff", "bin", "zyndiff"), "n");
    setup({ execPath: join(home, ".zyndiff", "bin", "zyndiff"), env: { ZYNDIFF_LEGACY_INSTALL_DIR: custom } }).run();
    expect(existsSync(custom)).toBe(false);
  });

  test("cleanup deletes only what the installer left behind: .diffle-notes in a shared dir survives", () => {
    const shared = join(home, "tools", "shared");
    write(join(shared, "diffle"), BINARY);
    write(join(shared, ".diffle-notes"), "mine");
    write(join(shared, ".diffle.new-123"), "staged");
    write(join(shared, ".diffle.exe.old-1760000000000"), "retired");
    setup({ execPath: join(shared, "diffle"), env: { ZYNDIFF_INSTALL_DIR: shared, PATH: shared } }).run();
    expect(readdirSync(shared).sort()).toEqual([".diffle-notes", "zyndiff"]);
  });

  test("isLeftover matches the staging and retired names exactly", () => {
    for (const name of [".diffle.new-1", ".diffle.new-12-ab34", ".diffle.exe.new", ".diffle.exe.old", ".diffle.exe.old-1760000000000", ".diffle.old"]) expect(isLeftover(name)).toBe(true);
    for (const name of [".diffle-notes", ".diffle.notes", ".diffle", ".diffle.exe", ".diffle.settings", "diffle.exe.old", ".zyndiff.new-1"]) expect(isLeftover(name)).toBe(false);
  });

  test("a retry with neither env var finds the dirs the first run remembered", () => {
    const custom = join(home, "tools", "old");
    const target = join(home, "tools", "new");
    write(join(custom, "diffle"), BINARY);
    const cursor = join(home, ".cursor", "mcp.json");
    write(cursor, `{\n  // jsonc\n  "mcpServers": { "diffle": { "command": "x" } }\n}\n`);
    const env = { ZYNDIFF_LEGACY_INSTALL_DIR: custom, ZYNDIFF_INSTALL_DIR: target, PATH: target };
    setup({ execPath: join(custom, "diffle"), env }).run();
    expect(existsSync(join(custom, "diffle"))).toBe(true);
    expect(readUserState(home).migration).toEqual({ legacyDir: custom, installDir: target });

    rmSync(cursor); // the user fixed the config; the next launch is the installed zyndiff, with no env vars
    const retry = setup({ execPath: join(target, "zyndiff"), env: { PATH: target } });
    retry.run();
    expect(existsSync(custom)).toBe(false);
    expect(readUserState(home).migration).toBeUndefined();
  });

  test("an inherited PATH is not persistent: PATH=<zyndiff bin> ZYNDIFF_NO_MODIFY_PATH=1 diffle keeps diffle", () => {
    installLegacy();
    write(join(home, ".zshrc"), OLD_BLOCK(join(home, ".diffle", "bin")).join("\n"));
    const logs: string[] = [];
    migrateInstallDir({
      home, platform: "linux", execPath: legacyBin(), stopServers: () => {}, log: (line) => logs.push(line),
      env: { PATH: join(home, ".zyndiff", "bin"), ZYNDIFF_NO_MODIFY_PATH: "1" },
    });
    expect(existsSync(legacyBin())).toBe(true);
    expect(logs.join("\n")).toContain("ZYNDIFF_NO_MODIFY_PATH is set");
  });

  test("a hand-written rc line that already names the destination counts as reachable", () => {
    installLegacy();
    write(join(home, ".zshrc"), `export PATH="$HOME/.zyndiff/bin:$PATH"\n`);
    migrateInstallDir({
      home, platform: "linux", execPath: legacyBin(), stopServers: () => {}, log: () => {},
      env: { ZYNDIFF_NO_MODIFY_PATH: "1" },
    });
    expect(existsSync(join(home, ".diffle"))).toBe(false);
  });

  test("a stale managed PATH block is rewritten even though the diffle bin dir is gone", () => {
    const zyndiff = join(home, ".zyndiff", "bin", "zyndiff");
    write(zyndiff, "n");
    const rc = join(home, ".zshrc");
    write(rc, OLD_BLOCK(join(home, ".diffle", "bin")).join("\n"));
    setup({ execPath: zyndiff, env: { PATH: "/usr/bin" } }).run();
    expect(read(rc)).toBe(["# >>> zyndiff >>>", `export PATH="${join(home, ".zyndiff", "bin")}:$PATH"`, "# <<< zyndiff <<<"].join("\n"));
    expect(readUserState(home).legacyPathChecked).toBe(true);
    // checked once: a later stale block is left for the user, no scan on every launch
    write(rc, OLD_BLOCK(join(home, ".diffle", "bin")).join("\n"));
    setup({ execPath: zyndiff, env: { PATH: "/usr/bin" } }).run();
    expect(read(rc)).toContain("# >>> diffle >>>");
  });

  test("a stale user PATH entry is swapped on windows when the diffle bin dir is gone", () => {
    const zyndiff = join(home, ".zyndiff", "bin", "zyndiff.exe");
    write(zyndiff, "n");
    const store = memoryStore(`C:\\Windows;${join(home, ".diffle", "bin")}`);
    setup({ platform: "win32", execPath: zyndiff, pathStore: store }).run();
    expect(store.value).toBe(`C:\\Windows;${join(home, ".zyndiff", "bin")}`);
  });

  test("a failed copy keeps the diffle install and reports", () => {
    installLegacy();
    write(join(home, ".zyndiff"), "a file where the bin dir should go");
    const { run, logs } = setup();
    expect(() => run()).toThrow();
    expect(existsSync(legacyBin())).toBe(true);
    expect(logs).toEqual([]);
  });

  test("an already identical zyndiff binary is left alone", () => {
    installLegacy();
    write(join(home, ".zyndiff", "bin", "zyndiff"), BINARY);
    const { run, logs } = setup();
    run();
    expect(logs.some((line) => line.includes("already installed"))).toBe(true);
    expect(existsSync(join(home, ".diffle"))).toBe(false);
  });

  test("an older zyndiff binary is replaced by the one that is running", () => {
    installLegacy();
    write(join(home, ".zyndiff", "bin", "zyndiff"), "older");
    setup().run();
    expect(readFileSync(join(home, ".zyndiff", "bin", "zyndiff"), "utf8")).toBe(BINARY);
  });

  test("a diffle-named binary outside the diffle install dir is ignored", () => {
    installLegacy();
    const elsewhere = join(home, "downloads", "diffle-linux-x64");
    write(elsewhere, BINARY);
    const { run, logs } = setup({ execPath: elsewhere });
    expect(run()).toBe("");
    expect(logs).toEqual([]);
    expect(existsSync(legacyBin())).toBe(true);
  });
});

describe("install dir migration from a zyndiff binary", () => {
  const zyndiff = () => join(home, ".zyndiff", "bin", "zyndiff");

  test("removes diffle leftovers without copying itself", () => {
    write(zyndiff(), "newer");
    installLegacy();
    write(join(home, ".diffle", "bin", ".diffle.new-123"), "staged");
    const { run, stops } = setup({ execPath: zyndiff() });
    run();
    expect(existsSync(join(home, ".diffle"))).toBe(false);
    expect(readFileSync(zyndiff(), "utf8")).toBe("newer");
    expect(stops).toEqual([1]);
  });

  test("an empty or leftover-only diffle bin dir needs no process scan", () => {
    write(zyndiff(), "newer");
    write(join(home, ".diffle", "bin", ".diffle.exe.old"), "retired");
    const { run, stops, logs } = setup({ execPath: zyndiff(), platform: "win32" });
    run();
    expect(stops).toEqual([]);
    expect(logs.join("\n")).not.toContain("PATH");
    expect(existsSync(join(home, ".diffle"))).toBe(false);
  });

  test("nothing to do is one existsSync", () => {
    write(zyndiff(), "newer");
    const { run, logs } = setup({ execPath: zyndiff() });
    expect(run()).toBe("");
    expect(logs).toEqual([]);
  });

  test("a zyndiff binary installed in the legacy dir keeps its own dir and PATH entry", () => {
    const dir = join(home, "shared");
    write(join(dir, "zyndiff"), "n");
    write(join(dir, "diffle"), "d");
    const rc = join(home, ".zshrc");
    write(rc, OLD_BLOCK(dir).join("\n"));
    setup({ env: { DIFFLE_INSTALL_DIR: dir }, execPath: join(dir, "zyndiff") }).run();
    expect(readdirSync(dir)).toEqual(["zyndiff"]);
    expect(readFileSync(rc, "utf8")).toBe(OLD_BLOCK(dir).join("\n"));
  });
});

describe("windows layout", () => {
  const legacyDir = () => join(home, ".diffle", "bin");

  test("the running exe is renamed aside and the user PATH entry swapped in place", () => {
    installLegacy("win32");
    const store = memoryStore(`C:\\Windows;${legacyDir()}\\;%USERPROFILE%\\bin`);
    const { run } = setup({ platform: "win32", execPath: legacyBin("win32"), pathStore: store });
    run();
    expect(readFileSync(join(home, ".zyndiff", "bin", "zyndiff.exe"), "utf8")).toBe(BINARY);
    expect(store.value).toBe(`C:\\Windows;${join(home, ".zyndiff", "bin")};%USERPROFILE%\\bin`);
    expect(existsSync(legacyBin("win32"))).toBe(false);
  });

  test.skipIf(process.platform !== "win32")("a locked exe is deferred and a later zyndiff run removes it", async () => {
    installLegacy("win32");
    const locked = legacyBin("win32");
    writeFileSync(locked, readFileSync(process.execPath));
    const holder = Bun.spawn([locked, "-e", "setTimeout(() => {}, 60000)"], { stdout: "ignore", stderr: "ignore" });
    try {
      await Bun.sleep(300);
      const first = setup({ platform: "win32", execPath: locked, pathStore: memoryStore([join(home, ".zyndiff", "bin")].join(";")) });
      first.run();
      expect(existsSync(locked)).toBe(false);
      expect(readdirSync(dirname(locked))).toEqual([".diffle.exe.old"]);
      expect(first.logs.some((line) => line.includes("still in use"))).toBe(true);
      holder.kill();
      await holder.exited;
      const later = setup({ platform: "win32", execPath: join(home, ".zyndiff", "bin", "zyndiff.exe"), pathStore: memoryStore([join(home, ".zyndiff", "bin")].join(";")) });
      later.run();
      expect(existsSync(join(home, ".diffle"))).toBe(false);
    } finally {
      holder.kill();
    }
  });
});

describe("swapPathEntry", () => {
  const old = "C:\\Users\\u\\.diffle\\bin";
  const next = "C:\\Users\\u\\.zyndiff\\bin";

  test("replaces in place, keeping every other entry byte for byte", () => {
    expect(swapPathEntry(`A;%SystemRoot%\\x;${old};B`, old, next)).toBe(`A;%SystemRoot%\\x;${next};B`);
  });

  test("matches case-insensitively and ignores a trailing slash", () => {
    expect(swapPathEntry(`${old.toUpperCase()}\\;B`, old, next)).toBe(`${next};B`);
  });

  test("ignores a trailing newline and whitespace on entries", () => {
    expect(swapPathEntry(`A;${old}\r\n`, old, next)).toBe(`A;${next}`);
    expect(swapPathEntry(`A; ${old}\\ \n;B`, old, next)).toBe(`A;${next};B`);
    const store = { read: () => `A;${next}\n`, write: () => {} };
    expect(userPathHas(store, next)).toBe(true);
  });

  test("never duplicates an existing zyndiff entry", () => {
    expect(swapPathEntry(`${next};A;${old}`, old, next)).toBe(`${next};A`);
    expect(swapPathEntry(`${old};A;${next};${old}`, old, next)).toBe(`A;${next}`);
  });

  test("returns null when there is no diffle entry", () => {
    expect(swapPathEntry("A;B", old, next)).toBeNull();
  });
});

describe("swapBlocks", () => {
  const legacy = "/h/.diffle/bin";
  const fresh = "/h/.zyndiff/bin";

  test("fish and posix bodies are rewritten with the new dir", () => {
    const fish = ["x", "", "# >>> diffle >>>", `fish_add_path "${legacy}"`, "# <<< diffle <<<"];
    expect(swapBlocks(fish, legacy, fresh)).toEqual(["x", "", "# >>> zyndiff >>>", `fish_add_path "${fresh}"`, "# <<< zyndiff <<<"]);
  });

  test("the bash_profile shim keeps its body", () => {
    const shim = ["# >>> diffle >>>", '[ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc"', "# <<< diffle <<<"];
    expect(swapBlocks(shim, legacy, fresh)).toEqual(["# >>> zyndiff >>>", '[ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc"', "# <<< zyndiff <<<"]);
  });

  test("an existing zyndiff block means the diffle block is dropped, not duplicated", () => {
    const lines = ["a", "", ...OLD_BLOCK(legacy), "", "# >>> zyndiff >>>", `export PATH="${fresh}:$PATH"`, "# <<< zyndiff <<<"];
    expect(swapBlocks(lines, legacy, fresh)).toEqual(["a", "", "# >>> zyndiff >>>", `export PATH="${fresh}:$PATH"`, "# <<< zyndiff <<<"]);
  });

  test("an unterminated block and unrelated text are left alone", () => {
    expect(swapBlocks(["# >>> diffle >>>", "export PATH=x"], legacy, fresh)).toBeNull();
    expect(swapBlocks(["# diffle", "export PATH=/h/.diffle/bin"], legacy, fresh)).toBeNull();
  });
});

describe("per-shell rc files", () => {
  const cases: [string, string[], Record<string, string>][] = [
    ["zsh", [".zshrc"], {}],
    ["bash", [".bashrc"], {}],
    ["posix profile", [".profile"], {}],
    ["fish", [".config", "fish", "config.fish"], {}],
    ["zdotdir zsh", ["zsh", ".zshrc"], { ZDOTDIR: "<home>/zsh" }],
  ];
  for (const [label, parts, env] of cases) {
    test(`rewrites the block the installer wrote for ${label}`, () => {
      installLegacy();
      const rc = join(home, ...parts);
      const dir = join(home, ".diffle", "bin");
      write(rc, `before\n\n# >>> diffle >>>\nexport PATH="${dir}:$PATH"\n# <<< diffle <<<\nafter\n`);
      const resolved = Object.fromEntries(Object.entries(env).map(([k, v]) => [k, v.replace("<home>", home)]));
      setup({ env: { ...resolved, PATH: "/usr/bin" } }).run();
      expect(readFileSync(rc, "utf8")).toBe(`before\n\n# >>> zyndiff >>>\nexport PATH="${join(home, ".zyndiff", "bin")}:$PATH"\n# <<< zyndiff <<<\nafter\n`);
    });
  }

  test("rewrites the bash_profile shim too", () => {
    installLegacy();
    write(join(home, ".bash_profile"), '# >>> diffle >>>\n[ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc"\n# <<< diffle <<<\n');
    setup().run();
    expect(readFileSync(join(home, ".bash_profile"), "utf8")).toBe('# >>> zyndiff >>>\n[ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc"\n# <<< zyndiff <<<\n');
  });
});
