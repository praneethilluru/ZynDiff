import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDataDirStep, pendingLegacyDataDirs, removeEmptyLegacyDirs } from "../src/core/migration/dataDir";
import { listMigrationConflicts } from "../src/core/migration/dataDirConflicts";
import { acquireLock } from "../src/core/migration/dataDirGuards";
import { homeDataDir } from "../src/core/dataDir";
import { createReviewRecord, markCommentAddressed, readReviewRecord, replyToComment, requestRereview, returnFeedback } from "../src/core/reviewRecords";
import { listSessions, registerSession } from "../src/core/sessions";
import { readUserState } from "../src/core/userState";

let home: string;
const comment = (id: string) => ({ id, file: "a.ts", line: 3, lineContent: "+x", text: `note ${id}`, createdAt: "2026-01-01T00:00:00.000Z" });
const session = (sessionId: string) => ({ sessionId, reviewId: "r", pid: 1, port: 5, url: "http://localhost:5", cwd: "/x", host: "cli" as const, startedAt: "2026-01-01T00:00:00.000Z" });

// builds records/sessions through the real api by pointing the data dir at `dir`
function seed(dir: string, ids: string[]): void {
  const before = process.env.ZYNDIFF_DATA_DIR;
  process.env.ZYNDIFF_DATA_DIR = dir;
  try {
    for (const id of ids) {
      const rec = createReviewRecord({ target: { cwd: home, ref: "main" }, comments: [comment("c1"), comment("c2")], viewed: ["a.ts"] });
      // rewrite under a fixed id so tests can collide ids across dirs
      const from = join(dir, "reviews", rec.id);
      const file = join(from, "review.json");
      writeFileSync(file, readFileSync(file, "utf8").replace(rec.id, id));
      renameSync(from, join(dir, "reviews", id));
    }
    registerSession(session(`s-${ids[ids.length - 1]}`));
  } finally {
    if (before === undefined) delete process.env.ZYNDIFF_DATA_DIR; else process.env.ZYNDIFF_DATA_DIR = before;
  }
}
const dd = (name: string) => join(home, name);
const step = (extra = {}) => createDataDirStep({ home, override: "", warn: () => {}, liveWriters: () => [], ...extra });
function readAll(dir: string, id: string) {
  const prev = process.env.ZYNDIFF_DATA_DIR;
  process.env.ZYNDIFF_DATA_DIR = dir;
  try { return { rec: readReviewRecord(id), sessions: listSessions() }; } finally { if (prev === undefined) delete process.env.ZYNDIFF_DATA_DIR; else process.env.ZYNDIFF_DATA_DIR = prev; }
}

beforeEach(() => { home = mkdtempSync(join(tmpdir(), "zyndiff-mig-")); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

describe("data dir migration", () => {
  it("is a no-op when neither or only ~/.zyndiff exists", () => {
    step().run();
    expect(existsSync(dd(".zyndiff"))).toBe(false);
    mkdirSync(dd(".zyndiff"));
    writeFileSync(join(dd(".zyndiff"), "state.json"), "{}");
    step().run();
    expect(readFileSync(join(dd(".zyndiff"), "state.json"), "utf8")).toBe("{}");
  });

  it("renames a diffle-only dir; records keep comments, rounds, replies and addressed state", () => {
    const old = dd(".diffle");
    process.env.ZYNDIFF_DATA_DIR = old;
    const rec = createReviewRecord({ target: { cwd: home, ref: "main" }, comments: [comment("c1"), comment("c2")], viewed: ["a.ts"] });
    returnFeedback(rec.id, "fix");
    replyToComment(rec.id, "c1", "done", "agent");
    markCommentAddressed(rec.id, "c1");
    requestRereview(rec.id);
    const { updateReviewRecord } = require("../src/core/reviewRecords");
    updateReviewRecord(rec.id, { lastRound: { capturedAt: "2026-02-01T00:00:00.000Z", blobs: { "a.ts": "abc" } } });
    registerSession(session("s1"));
    writeFileSync(join(old, "state.json"), JSON.stringify({ seenVersion: "0.28.0" }));
    const before = readReviewRecord(rec.id);
    delete process.env.ZYNDIFF_DATA_DIR;

    expect(step().run()).toContain(".zyndiff");
    expect(existsSync(old)).toBe(false);
    const { rec: after, sessions } = readAll(dd(".zyndiff"), rec.id);
    expect(after).toEqual(before);
    expect(after!.comments[0]!.status).toBe("addressed");
    expect(after!.comments[0]!.replies).toHaveLength(1);
    expect(after!.lastRound?.blobs["a.ts"]).toBe("abc");
    expect(sessions.map((s) => s.sessionId)).toEqual(["s1"]);
    expect(readUserState(home).seenVersion).toBe("0.28.0");
    expect(homeDataDir(home)).toBe(dd(".zyndiff"));
  });

  it("merges when both exist: zyndiff wins on a clashing id, diffle-only records and sessions carry over", () => {
    seed(dd(".zyndiff"), ["shared", "mine"]);
    seed(dd(".diffle"), ["shared", "theirs"]);
    writeFileSync(join(dd(".diffle"), "reviews", "shared", "review.json"), '{"id":"shared","marker":"diffle"}');
    writeFileSync(join(dd(".zyndiff"), "state.json"), JSON.stringify({ seenVersion: "new" }));
    writeFileSync(join(dd(".diffle"), "state.json"), JSON.stringify({ seenVersion: "old", updateCheckedAt: "t" }));
    const zyndiffShared = readFileSync(join(dd(".zyndiff"), "reviews", "shared", "review.json"), "utf8");
    const warnings: string[] = [];

    const diffleShared = readFileSync(join(dd(".diffle"), "reviews", "shared", "review.json"), "utf8");

    step({ warn: (m: string) => warnings.push(m) }).run();
    // the clashing diffle record is parked under migration-conflicts, verified; nothing stays in ~/.diffle
    expect(readFileSync(join(dd(".zyndiff"), "reviews", "shared", "review.json"), "utf8")).toBe(zyndiffShared);
    expect(readFileSync(join(dd(".zyndiff"), "migration-conflicts", "shared", "review.json"), "utf8")).toBe(diffleShared);
    expect(existsSync(dd(".diffle"))).toBe(false);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(join(dd(".zyndiff"), "migration-conflicts"));
    expect(listMigrationConflicts(home)).toEqual([join(dd(".zyndiff"), "migration-conflicts", "shared")]);
    expect(readAll(dd(".zyndiff"), "theirs").rec?.comments).toHaveLength(2);
    expect(existsSync(join(dd(".diffle"), "reviews", "theirs"))).toBe(false);
    expect(readAll(dd(".zyndiff"), "mine").sessions.map((s) => s.sessionId).sort()).toEqual(["s-mine", "s-theirs"]);
    expect(readUserState(home)).toEqual({ seenVersion: "new", updateCheckedAt: "t" });
  });

  it("a conflict with the installer bin dir present leaves only bin, which then goes with the empty dir", () => {
    seed(dd(".zyndiff"), ["shared"]);
    seed(dd(".diffle"), ["shared"]);
    writeFileSync(join(dd(".diffle"), "reviews", "shared", "review.json"), '{"id":"shared","marker":"diffle"}');
    mkdirSync(join(dd(".diffle"), "bin"), { recursive: true });
    writeFileSync(join(dd(".diffle"), "bin", "diffle"), "x");
    step().run();
    expect(readdirSync(dd(".diffle"))).toEqual(["bin"]);
    expect(existsSync(join(dd(".zyndiff"), "migration-conflicts", "shared", "review.json"))).toBe(true);
    rmSync(join(dd(".diffle"), "bin"), { recursive: true });
    removeEmptyLegacyDirs(home);
    expect(existsSync(dd(".diffle"))).toBe(false);
    expect(step().run()).toBeUndefined();
  });

  it("refuses to park through a junction that points at the legacy record", () => {
    seed(dd(".zyndiff"), ["shared"]);
    seed(dd(".diffle"), ["shared"]);
    writeFileSync(join(dd(".diffle"), "reviews", "shared", "review.json"), '{"id":"shared","marker":"diffle"}');
    symlinkSync(join(dd(".diffle"), "reviews"), join(dd(".zyndiff"), "migration-conflicts"), "junction");
    expect(() => step().run()).toThrow();
    expect(readFileSync(join(dd(".diffle"), "reviews", "shared", "review.json"), "utf8")).toBe('{"id":"shared","marker":"diffle"}');
  });

  describe("retry after a partial delete", () => {
    const setup = () => {
      seed(dd(".zyndiff"), ["shared"]);
      seed(dd(".diffle"), ["shared"]);
      const record = join(dd(".diffle"), "reviews", "shared");
      writeFileSync(join(record, "review.json"), '{"id":"shared","marker":"diffle"}');
      writeFileSync(join(record, "extra.txt"), "extra");
      const parkedCopy = join(dd(".zyndiff"), "migration-conflicts", "shared");
      cpSync(record, parkedCopy, { recursive: true });
      rmSync(join(record, "extra.txt"));
      return { record, parkedCopy };
    };

    it("cleans up when every remaining source file matches the parked copy", () => {
      const { parkedCopy } = setup();
      step().run();
      expect(existsSync(dd(".diffle"))).toBe(false);
      expect(readFileSync(join(parkedCopy, "extra.txt"), "utf8")).toBe("extra");
    });

    it("refuses when a remaining file differs or is extra", () => {
      const { record } = setup();
      writeFileSync(join(record, "review.json"), '{"changed":true}');
      expect(() => step().run()).toThrow();
      expect(existsSync(join(record, "review.json"))).toBe(true);
      rmSync(join(record, "review.json"));
      writeFileSync(join(record, "new.txt"), "n");
      expect(() => step().run()).toThrow();
      expect(existsSync(join(record, "new.txt"))).toBe(true);
    });
  });

  it("keeps a clashing record in place when a different parked copy already exists", () => {
    seed(dd(".zyndiff"), ["shared"]);
    seed(dd(".diffle"), ["shared"]);
    writeFileSync(join(dd(".diffle"), "reviews", "shared", "review.json"), '{"id":"shared","marker":"diffle"}');
    mkdirSync(join(dd(".zyndiff"), "migration-conflicts", "shared"), { recursive: true });
    writeFileSync(join(dd(".zyndiff"), "migration-conflicts", "shared", "review.json"), '{"older":true}');
    expect(() => step().run()).toThrow();
    expect(existsSync(join(dd(".diffle"), "reviews", "shared", "review.json"))).toBe(true);
    expect(readFileSync(join(dd(".zyndiff"), "migration-conflicts", "shared", "review.json"), "utf8")).toBe('{"older":true}');
  });

  it("deletes ~/.diffle entirely once everything is confirmed in ~/.zyndiff", () => {
    seed(dd(".zyndiff"), ["a"]);
    seed(dd(".diffle"), ["b"]);
    step().run();
    expect(existsSync(dd(".diffle"))).toBe(false);
    expect(readAll(dd(".zyndiff"), "b").rec?.id).toBe("b");
    // idempotent
    expect(step().run()).toBeUndefined();
  });

  it("keeps both dirs on a simulated copy failure, names what is left, and retries clean", () => {
    seed(dd(".zyndiff"), ["a"]);
    seed(dd(".diffle"), ["b", "c"]);
    let copies = 0;
    const flaky = { copyFile: (from: string, to: string) => { if (++copies === 2) throw new Error("EBUSY: simulated lock"); copyFileSync(from, to); } };
    const warnings: string[] = [];
    expect(() => step({ ops: flaky, warn: (m: string) => warnings.push(m) }).run()).toThrow();
    expect(existsSync(dd(".diffle"))).toBe(true);
    expect(existsSync(dd(".zyndiff"))).toBe(true);
    expect(warnings.join("\n")).toContain("EBUSY");
    expect(warnings.join("\n")).toContain(dd(".diffle"));
    // nothing half-copied is visible as a record
    expect(readdirNames(join(dd(".zyndiff"), "reviews")).some((n) => n.includes(".migrating"))).toBe(false);

    step().run();
    expect(existsSync(dd(".diffle"))).toBe(false);
    expect(readAll(dd(".zyndiff"), "b").rec?.id).toBe("b");
    expect(readAll(dd(".zyndiff"), "c").rec?.id).toBe("c");
  });

  it("falls back to reading ~/.diffle when the rename fails and nothing was copied", () => {
    seed(dd(".diffle"), ["b"]);
    const failAll = { copyFile: () => { throw new Error("EACCES"); } };
    expect(() => step({ ops: failAll, rename: () => { throw new Error("EPERM"); } }).run()).toThrow();
    expect(existsSync(join(dd(".diffle"), "reviews", "b", "review.json"))).toBe(true);
  });

  it("migrates a loupe-only dir, diffle first then loupe when both exist", () => {
    seed(dd(".loupe"), ["old"]);
    step().run();
    expect(existsSync(dd(".loupe"))).toBe(false);
    expect(readAll(dd(".zyndiff"), "old").rec?.id).toBe("old");

    seed(dd(".diffle"), ["d"]);
    seed(dd(".loupe"), ["l"]);
    step().run();
    expect(existsSync(dd(".diffle"))).toBe(false);
    expect(existsSync(dd(".loupe"))).toBe(false);
    expect(readAll(dd(".zyndiff"), "d").rec?.id).toBe("d");
    expect(readAll(dd(".zyndiff"), "l").rec?.id).toBe("l");
  });

  it("loupe+diffle with no ~/.zyndiff: diffle is renamed, loupe merges in", () => {
    seed(dd(".diffle"), ["d"]);
    seed(dd(".loupe"), ["l"]);
    step().run();
    expect(existsSync(dd(".loupe"))).toBe(false);
    expect(readAll(dd(".zyndiff"), "d").rec?.id).toBe("d");
    expect(readAll(dd(".zyndiff"), "l").rec?.id).toBe("l");
  });

  it("leaves the installer bin dir alone in the merge path", () => {
    seed(dd(".zyndiff"), ["a"]);
    seed(dd(".diffle"), ["b"]);
    mkdirSync(join(dd(".diffle"), "bin"));
    writeFileSync(join(dd(".diffle"), "bin", "diffle"), "x");
    step().run();
    expect(existsSync(join(dd(".diffle"), "bin", "diffle"))).toBe(true);
    expect(existsSync(join(dd(".zyndiff"), "bin"))).toBe(false);
  });

  it("with a custom data dir, moves only home-level state and leaves records alone", () => {
    seed(dd(".diffle"), ["b"]);
    writeFileSync(join(dd(".diffle"), "state.json"), JSON.stringify({ seenVersion: "9" }));
    step({ override: join(home, "elsewhere") }).run();
    expect(readUserState(home).seenVersion).toBe("9");
    expect(existsSync(join(dd(".zyndiff"), "reviews"))).toBe(false);
    expect(existsSync(join(dd(".diffle"), "reviews", "b", "review.json"))).toBe(true);
    // an override equal to the default migrates everything
    step({ override: dd(".zyndiff") }).run();
    expect(existsSync(dd(".diffle"))).toBe(false);
    expect(readAll(dd(".zyndiff"), "b").rec?.id).toBe("b");
  });

  it("bin forces the per-entry path even with no ~/.zyndiff, leaving only bin behind", () => {
    seed(dd(".diffle"), ["b"]);
    mkdirSync(join(dd(".diffle"), "bin"));
    writeFileSync(join(dd(".diffle"), "bin", "diffle"), "x");
    step({ rename: () => { throw new Error("must not rename the whole dir"); } }).run();
    expect(readAll(dd(".zyndiff"), "b").rec?.id).toBe("b");
    expect(readdirSync(dd(".diffle"))).toEqual(["bin"]);
    rmSync(join(dd(".diffle"), "bin"), { recursive: true });
    removeEmptyLegacyDirs(home);
    expect(existsSync(dd(".diffle"))).toBe(false);
  });

  it("never deletes when ~/.zyndiff is a link to ~/.diffle", () => {
    seed(dd(".diffle"), ["b"]);
    try { symlinkSync(dd(".diffle"), dd(".zyndiff"), "junction"); } catch { return; }
    const warnings: string[] = [];
    step({ warn: (m: string) => warnings.push(m) }).run();
    expect(existsSync(join(dd(".diffle"), "reviews", "b", "review.json"))).toBe(true);
    expect(warnings.join(" ")).toContain("same tree");
  });

  it("defers while a legacy writer is live, then migrates once it is gone", () => {
    seed(dd(".diffle"), ["b"]);
    const warnings: string[] = [];
    expect(step({ liveWriters: () => ["mcp server pid 42"], warn: (m: string) => warnings.push(m) }).run()).toBe("deferred");
    expect(warnings).toHaveLength(1);
    expect(existsSync(dd(".zyndiff"))).toBe(false);
    step().run();
    expect(existsSync(dd(".diffle"))).toBe(false);
  });

  it("skips while a live process owns the lock, whatever its age", () => {
    seed(dd(".diffle"), ["b"]);
    const lock = join(home, ".zyndiff.migrating.lock");
    writeFileSync(lock, String(process.pid));
    const old = new Date(Date.now() - 60 * 60 * 1000);
    utimesSync(lock, old, old);
    expect(step().run()).toContain("skipped");
    expect(existsSync(dd(".diffle"))).toBe(true);
    expect(readFileSync(lock, "utf8")).toBe(String(process.pid));
  });

  it("takes over a lock whose owner is dead, and releases it afterwards", () => {
    seed(dd(".diffle"), ["b"]);
    const lock = join(home, ".zyndiff.migrating.lock");
    writeFileSync(lock, "999999999");
    step().run();
    expect(existsSync(dd(".diffle"))).toBe(false);
    expect(existsSync(lock)).toBe(false);
  });

  it("release leaves a lock alone once someone else owns it", () => {
    const lock = join(home, "x.lock");
    const release = acquireLock(lock)!;
    expect(release).toBeTruthy();
    writeFileSync(lock, "424242");
    release();
    expect(readFileSync(lock, "utf8")).toBe("424242");
    expect(acquireLock(lock, () => true)).toBeNull();
    expect(acquireLock(lock, () => false)).toBeTruthy();
  });

  it("defers (fails closed) when the process table cannot be read", () => {
    seed(dd(".diffle"), ["b"]);
    const warnings: string[] = [];
    const broken = () => { throw new Error("ps exited 1"); };
    expect(step({ liveWriters: broken, warn: (m: string) => warnings.push(m) }).run()).toBe("deferred");
    expect(warnings.join(" ")).toContain("ps exited 1");
    expect(warnings.join(" ")).toContain("doctor");
    expect(existsSync(dd(".zyndiff"))).toBe(false);
    expect(pendingLegacyDataDirs(home)).toEqual([dd(".diffle")]);
  });

  it("never deletes through a reviews dir that links into ~/.diffle/reviews", () => {
    seed(dd(".diffle"), ["b"]);
    mkdirSync(dd(".zyndiff"));
    try { symlinkSync(join(dd(".diffle"), "reviews"), join(dd(".zyndiff"), "reviews"), "junction"); } catch { return; }
    const warnings: string[] = [];
    expect(() => step({ warn: (m: string) => warnings.push(m) }).run()).toThrow();
    expect(existsSync(join(dd(".diffle"), "reviews", "b", "review.json"))).toBe(true);
    expect(readAll(dd(".zyndiff"), "b").rec?.id).toBe("b");
    expect(warnings.join(" ")).toContain("shares storage");
  });

  it("does not follow or delete a symlink inside the source", () => {
    seed(dd(".zyndiff"), ["a"]);
    seed(dd(".diffle"), ["b"]);
    const outside = join(home, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "keep.txt"), "x");
    try { symlinkSync(outside, join(dd(".diffle"), "sessions", "link"), "junction"); } catch { return; }
    expect(() => step().run()).toThrow();
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("x");
  });

  it("cleans staging dirs from dead pids only", () => {
    seed(dd(".zyndiff"), ["a"]);
    seed(dd(".diffle"), ["b"]);
    const dead = join(dd(".zyndiff"), "reviews", "zz.migrating-999999999");
    const live = join(dd(".zyndiff"), "reviews", `yy.migrating-${process.pid}`);
    mkdirSync(dead); mkdirSync(live);
    step().run();
    expect(existsSync(dead)).toBe(false);
    expect(existsSync(live)).toBe(true);
  });

  it("resolves to the old dir only while ~/.zyndiff does not exist yet", () => {
    mkdirSync(dd(".loupe"));
    expect(homeDataDir(home)).toBe(dd(".loupe"));
    mkdirSync(dd(".diffle"));
    expect(homeDataDir(home)).toBe(dd(".diffle"));
    mkdirSync(dd(".zyndiff"));
    expect(homeDataDir(home)).toBe(dd(".zyndiff"));
  });
});

function readdirNames(dir: string): string[] { return readdirSync(dir); }
