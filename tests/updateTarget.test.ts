import { describe, it, expect, test } from "bun:test";
import { transitionAssetName } from "../src/core/transitionAssets";
import { assetName, detectPackageManager, managerCommand, parseChecksum, platformTarget } from "../src/core/updateTarget";

describe("platformTarget / assetName", () => {
  it("maps platform + arch to a release slug", () => {
    expect(platformTarget("win32", "x64")).toBe("windows-x64");
    expect(platformTarget("darwin", "arm64")).toBe("darwin-arm64");
    expect(platformTarget("linux", "x64")).toBe("linux-x64");
  });

  it("adds .exe only for windows targets", () => {
    expect(assetName("windows-arm64")).toBe("zyndiff-windows-arm64.exe");
    expect(assetName("linux-x64")).toBe("zyndiff-linux-x64");
  });
});

describe("updater asset names", () => {
  test("every platform downloads the zyndiff asset, never the diffle transition copy", () => {
    for (const [platform, arch] of [["win32", "x64"], ["win32", "arm64"], ["darwin", "x64"], ["darwin", "arm64"], ["linux", "x64"], ["linux", "arm64"]] as const) {
      const asset = assetName(platformTarget(platform, arch));
      expect(asset.startsWith("zyndiff-")).toBe(true);
      expect(transitionAssetName(asset)).toBe(asset.replace("zyndiff-", "diffle-"));
    }
  });
});

describe("parseChecksum", () => {
  const manifest = [
    "aa".repeat(32) + "  zyndiff-linux-x64",
    "bb".repeat(32) + " *zyndiff-windows-x64.exe",
  ].join("\n");

  it("finds the sha for a named asset (with or without a binary marker)", () => {
    expect(parseChecksum(manifest, "zyndiff-linux-x64")).toBe("aa".repeat(32));
    expect(parseChecksum(manifest, "zyndiff-windows-x64.exe")).toBe("bb".repeat(32));
  });

  it("returns null for an unlisted asset", () => {
    expect(parseChecksum(manifest, "zyndiff-darwin-arm64")).toBeNull();
  });
});

describe("detectPackageManager", () => {
  it("recognizes manager-owned install paths", () => {
    expect(detectPackageManager("/opt/homebrew/Cellar/zyndiff/0.16.0/bin/zyndiff")).toBe("homebrew");
    expect(detectPackageManager("C:/Users/x/scoop/apps/zyndiff/current/zyndiff.exe")).toBe("scoop");
    expect(managerCommand("homebrew")).toBe("brew upgrade zyndiff");
  });

  it("recognizes binaries installed from the npm platform packages", () => {
    expect(detectPackageManager("/usr/local/lib/node_modules/zyndiff-linux-x64/bin/zyndiff")).toBe("npm");
    expect(detectPackageManager("/home/x/.nvm/versions/node/v22/lib/node_modules/zyndiff-darwin-arm64/bin/zyndiff")).toBe("npm");
    expect(detectPackageManager(String.raw`C:\Users\x\AppData\Roaming\npm\node_modules\zyndiff-win32-x64\bin\zyndiff.exe`)).toBe("npm");
    expect(detectPackageManager("/p/node_modules/.pnpm/zyndiff-linux-arm64@1.0.0/node_modules/zyndiff-linux-arm64/bin/zyndiff")).toBe("pnpm");
    expect(managerCommand("npm")).toBe("npm i -g zyndiff@latest");
  });

  it("tells pnpm and yarn global installs apart from npm", () => {
    const pnpm = [
      "/home/x/.local/share/pnpm/global/5/.pnpm/zyndiff-linux-x64@1.0.0/node_modules/zyndiff-linux-x64/bin/zyndiff",
      "/p/pnpm-global/5/node_modules/zyndiff-darwin-arm64/bin/zyndiff",
    ];
    const yarn = [
      "/home/x/.config/yarn/global/node_modules/zyndiff-linux-x64/bin/zyndiff",
      String.raw`C:\Users\x\AppData\Local\Yarn\Data\global\node_modules\zyndiff-win32-x64\bin\zyndiff.exe`,
      "/home/x/.yarn/berry/global/node_modules/zyndiff-linux-arm64/bin/zyndiff",
    ];
    for (const p of pnpm) expect(detectPackageManager(p)).toBe("pnpm");
    for (const p of yarn) expect(detectPackageManager(p)).toBe("yarn");
    expect(managerCommand("pnpm")).toBe("pnpm add -g zyndiff@latest");
    expect(managerCommand("yarn")).toBe("yarn global add zyndiff@latest");
    expect(managerCommand("npm")).toBe("npm i -g zyndiff@latest");
  });

  it("prefers npm over homebrew, scoop and system heuristics for npm global installs", () => {
    expect(detectPackageManager("/opt/homebrew/lib/node_modules/zyndiff-darwin-arm64/bin/zyndiff")).toBe("npm");
    expect(detectPackageManager("C:/Users/x/scoop/persist/nodejs/bin/node_modules/zyndiff-win32-x64/bin/zyndiff.exe")).toBe("npm");
    expect(detectPackageManager("/usr/lib/node_modules/zyndiff-linux-x64/bin/zyndiff")).toBe("npm");
  });

  it("does not mistake an unrelated node_modules path for npm", () => {
    expect(detectPackageManager("/proj/node_modules/zyndiff/bin/cli.js")).toBeNull();
    expect(detectPackageManager("/home/x/.zyndiff/bin/zyndiff")).toBeNull();
  });

  it("returns null for a standalone user install we may replace", () => {
    expect(detectPackageManager("C:/Users/x/.zyndiff/bin/zyndiff.exe")).toBeNull();
    expect(detectPackageManager("/home/x/.zyndiff/bin/zyndiff")).toBeNull();
  });
});
