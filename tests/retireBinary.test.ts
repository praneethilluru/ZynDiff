import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isRetiredLeftover, retireBinary, retiredName } from "../src/core/retireBinary";

const target = join("bin", "zyndiff.exe");

describe("retiredName", () => {
  test("uses the plain name when free, a timestamped one when taken", () => {
    expect(retiredName(target, false)).toBe(".zyndiff.exe.old");
    expect(retiredName(target, true, 42)).toBe(".zyndiff.exe.old-42");
  });

  test("recognises plain and timestamped leftovers only", () => {
    expect(isRetiredLeftover(".zyndiff.exe.old", target)).toBe(true);
    expect(isRetiredLeftover(".zyndiff.exe.old-42", target)).toBe(true);
    expect(isRetiredLeftover("zyndiff.exe", target)).toBe(false);
    expect(isRetiredLeftover(".zyndiff.exe.new", target)).toBe(false);
  });
});

describe("retireBinary", () => {
  let dir = "";
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test("moves the binary aside and clears stale leftovers", () => {
    dir = mkdtempSync(join(tmpdir(), "retire-"));
    const exe = join(dir, "zyndiff.exe");
    writeFileSync(exe, "current");
    writeFileSync(join(dir, ".zyndiff.exe.old"), "stale");
    writeFileSync(join(dir, ".zyndiff.exe.old-1"), "stale");
    retireBinary(exe);
    expect(readdirSync(dir)).toEqual([".zyndiff.exe.old"]);
  });
});
