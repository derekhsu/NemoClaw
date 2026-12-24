// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AFFECTED_HTTP_CACHE_SEMANTICS_VERSION,
  FIXED_HTTP_CACHE_SEMANTICS_VERSION,
  patchBundledNpmHttpCacheSemantics,
  patchBundledNpmHttpCacheSemanticsFromRegistry,
  REVIEWED_NPM_VERSION,
  verifyBundledNpmHttpCacheSemantics,
} from "../../scripts/lib/patch-bundled-npm-http-cache-semantics.mts";

import {
  failReplacementRename,
  corruptAfterReplacementRename,
} from "../support/bundled-npm-recovery-faults.js";

const temporaryDirectories: string[] = [];

function temporaryDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nemoclaw-npm-http-cache-semantics-"));
  temporaryDirectories.push(directory);
  return directory;
}

function writeJson(file: string, value: object): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function packageManifest(version: string): object {
  return {
    license: "BSD-2-Clause",
    main: "index.js",
    name: "http-cache-semantics",
    types: "index.js",
    version,
  };
}

function fixture(httpCacheSemanticsVersion: string) {
  const root = temporaryDirectory();
  const npmRoot = path.join(root, "npm");
  const replacementRoot = path.join(root, "replacement");
  writeJson(path.join(npmRoot, "package.json"), {
    name: "npm",
    version: REVIEWED_NPM_VERSION,
  });
  writeJson(
    path.join(npmRoot, "node_modules", "http-cache-semantics", "package.json"),
    packageManifest(httpCacheSemanticsVersion),
  );
  fs.writeFileSync(path.join(npmRoot, "node_modules", "http-cache-semantics", "old.js"), "old\n");
  const arboristBin = path.join(npmRoot, "node_modules", "@npmcli", "arborist", "bin", "index.js");
  fs.mkdirSync(path.dirname(arboristBin), { recursive: true });
  fs.writeFileSync(arboristBin, "#!/usr/bin/env node\n");
  const npmBin = path.join(npmRoot, "node_modules", ".bin");
  fs.mkdirSync(npmBin);
  fs.symlinkSync("../@npmcli/arborist/bin/index.js", path.join(npmBin, "arborist"));
  writeJson(
    path.join(replacementRoot, "package.json"),
    packageManifest(FIXED_HTTP_CACHE_SEMANTICS_VERSION),
  );
  fs.writeFileSync(path.join(replacementRoot, "index.js"), "fixed\n");
  fs.chmodSync(replacementRoot, 0o700);
  return { npmRoot, replacementRoot };
}

function expectAffectedTreeUnchanged(target: ReturnType<typeof fixture>): void {
  expect(
    fs.existsSync(path.join(target.npmRoot, "node_modules", "http-cache-semantics", "old.js")),
  ).toBe(true);
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { force: true, recursive: true });
  }
});

describe("npm bundled http-cache-semantics remediation", () => {
  it("rejects an unreviewed npm identity before restoring its missing package", () => {
    const target = fixture(AFFECTED_HTTP_CACHE_SEMANTICS_VERSION);
    const live = path.join(target.npmRoot, "node_modules", "http-cache-semantics");
    const backup = `${live}.nemoclaw-backup-123-0123456789abcdef`;
    fs.renameSync(live, backup);
    writeJson(path.join(target.npmRoot, "package.json"), {
      name: "other",
      version: REVIEWED_NPM_VERSION,
    });
    expect(() => patchBundledNpmHttpCacheSemantics(target)).toThrow(
      "npm package identity has drifted",
    );
    expect(fs.existsSync(live)).toBe(false);
    expect(fs.readFileSync(path.join(backup, "old.js"), "utf8")).toBe("old\n");
  });

  it.each([
    { entrypoint: "direct", run: (target) => patchBundledNpmHttpCacheSemantics(target) },
    {
      entrypoint: "registry",
      run: (target) =>
        patchBundledNpmHttpCacheSemanticsFromRegistry(target.npmRoot, {
          commandRunner: () => {},
          prepareReplacement: () => ({
            replacementRoot: target.replacementRoot,
            cleanup: () => {},
          }),
        }),
    },
  ] satisfies Array<{
    entrypoint: string;
    run: (target: ReturnType<typeof fixture>) => { state: string };
  }>)("recovers an interrupted missing live package through $entrypoint", ({ run }) => {
    const target = fixture(AFFECTED_HTTP_CACHE_SEMANTICS_VERSION);
    const live = path.join(target.npmRoot, "node_modules", "http-cache-semantics");
    const backup = `${live}.nemoclaw-backup-123-0123456789abcdef`;
    // State left after the backup copy and live removal, before replacement rename.
    fs.cpSync(live, backup, { recursive: true });
    fs.rmSync(live, { recursive: true });
    const staging = path.join(
      target.npmRoot,
      "node_modules",
      ".http-cache-semantics.nemoclaw-stage-interrupted",
    );
    fs.mkdirSync(staging);
    fs.writeFileSync(path.join(staging, "unverified"), "preserve\n");

    expect(run(target).state).toBe("fixed");
    expect(verifyBundledNpmHttpCacheSemantics(target.npmRoot).state).toBe("fixed");
    expect(fs.existsSync(backup)).toBe(false);
    expect(fs.readFileSync(path.join(staging, "unverified"), "utf8")).toBe("preserve\n");
  });

  it("replaces the complete affected private package tree", () => {
    const target = fixture(AFFECTED_HTTP_CACHE_SEMANTICS_VERSION);

    const installed = path.join(target.npmRoot, "node_modules", "http-cache-semantics");
    const originalMetadata = fs.statSync(path.join(target.replacementRoot, "package.json"));
    expect(patchBundledNpmHttpCacheSemantics(target)).toMatchObject({
      httpCacheSemanticsVersion: FIXED_HTTP_CACHE_SEMANTICS_VERSION,
      npmVersion: REVIEWED_NPM_VERSION,
      state: "fixed",
    });
    expect(fs.statSync(installed).mode & 0o777).toBe(0o755);
    expect(fs.statSync(path.join(installed, "package.json"))).toMatchObject({
      uid: originalMetadata.uid,
      gid: originalMetadata.gid,
      mode: originalMetadata.mode,
    });
    expect(
      fs.existsSync(path.join(target.npmRoot, "node_modules", "http-cache-semantics", "old.js")),
    ).toBe(false);
    expect(
      fs.readFileSync(
        path.join(target.npmRoot, "node_modules", "http-cache-semantics", "index.js"),
        "utf8",
      ),
    ).toBe("fixed\n");
  });

  it("does not invoke npm or npx until the private package is replaced and verified", () => {
    const target = fixture(AFFECTED_HTTP_CACHE_SEMANTICS_VERSION);
    const commands: string[] = [];
    const postPatchAssertions: Record<string, () => void> = {
      npm: () => expect(verifyBundledNpmHttpCacheSemantics(target.npmRoot).state).toBe("fixed"),
      npx: () => expect(verifyBundledNpmHttpCacheSemantics(target.npmRoot).state).toBe("fixed"),
    };

    const result = patchBundledNpmHttpCacheSemanticsFromRegistry(target.npmRoot, {
      commandRunner(command) {
        commands.push(command);
        postPatchAssertions[command]?.();
      },
      prepareReplacement(commandRunner) {
        commandRunner("curl", []);
        commandRunner("tar", []);
        return {
          cleanup: () => commands.push("cleanup"),
          replacementRoot: target.replacementRoot,
        };
      },
    });

    expect(result.state).toBe("fixed");
    expect(commands).toEqual(["curl", "tar", "npm", "npx", "cleanup"]);
  });

  it("does not download when npm already contains the fixed release", () => {
    const target = fixture(FIXED_HTTP_CACHE_SEMANTICS_VERSION);
    const installed = path.join(target.npmRoot, "node_modules", "http-cache-semantics");
    fs.chmodSync(installed, 0o700);
    expect(patchBundledNpmHttpCacheSemantics(target)).toMatchObject({ state: "fixed" });
    expect(fs.statSync(installed).mode & 0o777).toBe(0o755);
    fs.chmodSync(installed, 0o700);
    const commands: string[] = [];

    expect(
      patchBundledNpmHttpCacheSemanticsFromRegistry(target.npmRoot, {
        commandRunner: (command) => commands.push(command),
        prepareReplacement: () => {
          throw new Error("unexpected download");
        },
      }),
    ).toMatchObject({ state: "fixed" });
    expect(commands).toEqual(["npm", "npx"]);
    expect(fs.statSync(installed).mode & 0o777).toBe(0o755);
    expectAffectedTreeUnchanged(target);
  });

  it("restores the original package when the replacement rename fails", () => {
    const target = fixture(AFFECTED_HTTP_CACHE_SEMANTICS_VERSION);
    const originalRenameSync = fs.renameSync.bind(fs);
    const renameSpy = vi
      .spyOn(fs, "renameSync")
      .mockImplementation(failReplacementRename(originalRenameSync));
    syncBuiltinESMExports();

    try {
      expect(() => patchBundledNpmHttpCacheSemantics(target)).toThrow(
        "injected replacement rename failure",
      );
    } finally {
      renameSpy.mockRestore();
      syncBuiltinESMExports();
    }

    expectAffectedTreeUnchanged(target);
    expect(() => verifyBundledNpmHttpCacheSemantics(target.npmRoot)).toThrow(
      `affected http-cache-semantics@${AFFECTED_HTTP_CACHE_SEMANTICS_VERSION}`,
    );
  });

  it("restores the original package when post-swap verification fails", () => {
    const target = fixture(AFFECTED_HTTP_CACHE_SEMANTICS_VERSION);
    const livePath = path.join(target.npmRoot, "node_modules", "http-cache-semantics");
    const originalRenameSync = fs.renameSync.bind(fs);
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation(
      corruptAfterReplacementRename(
        originalRenameSync,
        () => {
          writeJson(path.join(livePath, "package.json"), {
            ...packageManifest(FIXED_HTTP_CACHE_SEMANTICS_VERSION),
            main: "unexpected.js",
          });
        },
        false,
      ),
    );
    syncBuiltinESMExports();

    try {
      expect(() => patchBundledNpmHttpCacheSemantics(target)).toThrow(
        "npm bundled http-cache-semantics identity or package contract has drifted",
      );
    } finally {
      renameSpy.mockRestore();
      syncBuiltinESMExports();
    }

    expectAffectedTreeUnchanged(target);
    expect(() => verifyBundledNpmHttpCacheSemantics(target.npmRoot)).toThrow(
      `affected http-cache-semantics@${AFFECTED_HTTP_CACHE_SEMANTICS_VERSION}`,
    );
  });

  it("keeps the verified replacement when backup cleanup is partial", () => {
    const target = fixture(AFFECTED_HTTP_CACHE_SEMANTICS_VERSION);
    const originalRmSync = fs.rmSync.bind(fs);
    let injectedCleanupFailure = false;
    const rmSpy = vi
      .spyOn(fs, "rmSync")
      .mockImplementationOnce(originalRmSync)
      .mockImplementationOnce((targetPath) => {
        injectedCleanupFailure = true;
        originalRmSync(path.join(String(targetPath), "old.js"), { force: true });
        throw new Error("injected partial backup cleanup failure");
      })
      .mockImplementation(originalRmSync);
    syncBuiltinESMExports();

    try {
      expect(patchBundledNpmHttpCacheSemantics(target)).toMatchObject({ state: "fixed" });
    } finally {
      rmSpy.mockRestore();
      syncBuiltinESMExports();
    }

    expect(injectedCleanupFailure).toBe(true);
    expect(verifyBundledNpmHttpCacheSemantics(target.npmRoot)).toMatchObject({ state: "fixed" });
    expect(
      fs
        .readdirSync(path.join(target.npmRoot, "node_modules"))
        .some((entry) => entry.startsWith("http-cache-semantics.nemoclaw-backup-")),
    ).toBe(false);
  });

  it("fails closed when the affected backup cannot be removed", () => {
    const target = fixture(AFFECTED_HTTP_CACHE_SEMANTICS_VERSION);
    const originalRmSync = fs.rmSync.bind(fs);
    const rmSpy = vi
      .spyOn(fs, "rmSync")
      .mockImplementationOnce(originalRmSync)
      .mockImplementationOnce(() => {
        throw new Error("injected backup cleanup failure");
      })
      .mockImplementationOnce(() => {
        throw new Error("injected backup cleanup retry failure");
      })
      .mockImplementation(originalRmSync);
    syncBuiltinESMExports();

    let failure: unknown;
    try {
      patchBundledNpmHttpCacheSemantics(target);
    } catch (error) {
      failure = error;
    } finally {
      rmSpy.mockRestore();
      syncBuiltinESMExports();
    }

    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors.map(String)).toEqual([
      "Error: injected backup cleanup failure",
      "Error: injected backup cleanup retry failure",
    ]);
    expect(verifyBundledNpmHttpCacheSemantics(target.npmRoot)).toMatchObject({ state: "fixed" });
    expect(
      fs
        .readdirSync(path.join(target.npmRoot, "node_modules"))
        .some((entry) => entry.startsWith("http-cache-semantics.nemoclaw-backup-")),
    ).toBe(true);
    expect(
      patchBundledNpmHttpCacheSemanticsFromRegistry(target.npmRoot, {
        commandRunner: () => {},
        prepareReplacement: () => {
          throw new Error("unexpected download");
        },
      }),
    ).toMatchObject({ state: "fixed" });
    expect(
      fs
        .readdirSync(path.join(target.npmRoot, "node_modules"))
        .some((entry) => entry.startsWith("http-cache-semantics.nemoclaw-backup-")),
    ).toBe(false);
  });

  it("refuses an unrecognized retained backup before commands or package mutation", () => {
    const target = fixture(FIXED_HTTP_CACHE_SEMANTICS_VERSION);
    const backup = path.join(
      target.npmRoot,
      "node_modules",
      "http-cache-semantics.nemoclaw-backup-123-0123456789abcdef",
    );
    writeJson(
      path.join(backup, "package.json"),
      packageManifest(FIXED_HTTP_CACHE_SEMANTICS_VERSION),
    );
    const commandRunner = vi.fn();
    expect(() =>
      patchBundledNpmHttpCacheSemanticsFromRegistry(target.npmRoot, { commandRunner }),
    ).toThrow("retained backup cannot be verified");
    expect(() => patchBundledNpmHttpCacheSemantics(target)).toThrow(
      "retained backup cannot be verified",
    );
    expect(commandRunner).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(backup, "package.json"))).toBe(true);
    expectAffectedTreeUnchanged(target);
    writeJson(
      path.join(backup, "package.json"),
      packageManifest(AFFECTED_HTTP_CACHE_SEMANTICS_VERSION),
    );
    expect(patchBundledNpmHttpCacheSemantics(target)).toMatchObject({ state: "fixed" });
    expect(fs.existsSync(backup)).toBe(false);
  });

  it("retains HTTPS download for http-cache-semantics in offline environments", () => {
    vi.stubEnv("NPM_CONFIG_OFFLINE", "true");
    const target = fixture(AFFECTED_HTTP_CACHE_SEMANTICS_VERSION);
    const commands: string[] = [];
    expect(() =>
      patchBundledNpmHttpCacheSemanticsFromRegistry(target.npmRoot, {
        commandRunner(command, args) {
          commands.push(command);
          const archive = String(args[args.indexOf("--output") + 1]);
          fs.writeFileSync(archive, "tampered archive");
        },
      }),
    ).toThrow("http-cache-semantics replacement integrity mismatch");
    expect(commands).toEqual(["curl"]);
    expectAffectedTreeUnchanged(target);
  });

  it("reports the original patch failure when rollback also fails", () => {
    const target = fixture(AFFECTED_HTTP_CACHE_SEMANTICS_VERSION);
    const livePath = path.join(target.npmRoot, "node_modules", "http-cache-semantics");
    const originalRenameSync = fs.renameSync.bind(fs);
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation(
      corruptAfterReplacementRename(
        originalRenameSync,
        () => {
          writeJson(path.join(livePath, "package.json"), {
            ...packageManifest(FIXED_HTTP_CACHE_SEMANTICS_VERSION),
            main: "unexpected.js",
          });
        },
        true,
      ),
    );
    syncBuiltinESMExports();

    let failure: unknown;
    try {
      patchBundledNpmHttpCacheSemantics(target);
    } catch (error) {
      failure = error;
    } finally {
      renameSpy.mockRestore();
      syncBuiltinESMExports();
    }

    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors.map(String)).toEqual([
      expect.stringContaining(
        "npm bundled http-cache-semantics identity or package contract has drifted",
      ),
      "Error: injected rollback rename failure",
    ]);
    const backup = fs
      .readdirSync(path.join(target.npmRoot, "node_modules"))
      .find((entry) => entry.startsWith("http-cache-semantics.nemoclaw-backup-"));
    expect(backup).toBeDefined();
    expect(fs.existsSync(path.join(target.npmRoot, "node_modules", String(backup), "old.js"))).toBe(
      true,
    );
  });

  it("fails closed on npm layout drift and unsafe package members", () => {
    const drifted = fixture(AFFECTED_HTTP_CACHE_SEMANTICS_VERSION);
    writeJson(path.join(drifted.npmRoot, "package.json"), { name: "npm", version: "12.0.0" });
    expect(() => patchBundledNpmHttpCacheSemantics(drifted)).toThrow(
      "npm package identity has drifted",
    );
    expectAffectedTreeUnchanged(drifted);

    const duplicate = fixture(AFFECTED_HTTP_CACHE_SEMANTICS_VERSION);
    writeJson(
      path.join(
        duplicate.npmRoot,
        "node_modules",
        "nested",
        "http-cache-semantics",
        "package.json",
      ),
      packageManifest(AFFECTED_HTTP_CACHE_SEMANTICS_VERSION),
    );
    expect(() => patchBundledNpmHttpCacheSemantics(duplicate)).toThrow(
      "npm bundled http-cache-semantics layout has drifted",
    );
    expectAffectedTreeUnchanged(duplicate);

    const unsafe = fixture(AFFECTED_HTTP_CACHE_SEMANTICS_VERSION);
    fs.symlinkSync("package.json", path.join(unsafe.replacementRoot, "unsafe-link"));
    expect(() => patchBundledNpmHttpCacheSemantics(unsafe)).toThrow("unsafe member");
    expectAffectedTreeUnchanged(unsafe);

    const escapingBinLink = fixture(AFFECTED_HTTP_CACHE_SEMANTICS_VERSION);
    const outsideNodeModules = path.join(path.dirname(escapingBinLink.npmRoot), "outside.js");
    fs.writeFileSync(outsideNodeModules, "outside\n");
    fs.symlinkSync(
      "../../../../outside.js",
      path.join(escapingBinLink.npmRoot, "node_modules", ".bin", "escape"),
    );
    expect(() => patchBundledNpmHttpCacheSemantics(escapingBinLink)).toThrow(
      "npm package contains an unsafe symlink",
    );
    expectAffectedTreeUnchanged(escapingBinLink);
  });
});
