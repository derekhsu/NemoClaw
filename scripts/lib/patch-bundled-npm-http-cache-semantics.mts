#!/usr/bin/env -S node --experimental-strip-types

// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  cpSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const AFFECTED_HTTP_CACHE_SEMANTICS_VERSION = "4.2.0";
export const FIXED_HTTP_CACHE_SEMANTICS_VERSION = "4.3.0";
export const FIXED_HTTP_CACHE_SEMANTICS_INTEGRITY =
  "sha512-M5t5LlJpS1UHMjvwRQVdFHvPISGeLAxNcrWuJkeGh0KxsqCHZ1O3NXZU/8x7cD0BDcGW8kapxMKTvwlqrNkHkA==";
export const FIXED_HTTP_CACHE_SEMANTICS_TARBALL =
  "https://registry.npmjs.org/http-cache-semantics/-/http-cache-semantics-4.3.0.tgz";
export const REVIEWED_NPM_VERSION = "12.0.2";

const REVIEWED_HTTP_CACHE_SEMANTICS_VERSIONS = new Set([
  AFFECTED_HTTP_CACHE_SEMANTICS_VERSION,
  FIXED_HTTP_CACHE_SEMANTICS_VERSION,
]);

type JsonRecord = Record<string, unknown>;

function record(value: unknown, label: string): JsonRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be a JSON object`);
  }
  return value as JsonRecord;
}

function readJson(file: string, label: string): JsonRecord {
  const descriptor = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (!fstatSync(descriptor).isFile()) throw new Error(`${label} must be a real file: ${file}`);
    return record(JSON.parse(readFileSync(descriptor, "utf8")), label);
  } catch (error) {
    throw new Error(`${label} is invalid: ${String(error)}`);
  } finally {
    closeSync(descriptor);
  }
}

function realDirectory(directory: string, label: string): string {
  const resolved = resolve(directory);
  const metadata = lstatSync(resolved);
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    throw new Error(`${label} must be a real directory: ${resolved}`);
  }
  return realpathSync(resolved);
}

function rejectUnsafeTree(root: string): void {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.isSymbolicLink() || (!entry.isDirectory() && !entry.isFile())) {
      throw new Error(
        `replacement http-cache-semantics package contains an unsafe member: ${entry.name}`,
      );
    }
    if (entry.isDirectory()) rejectUnsafeTree(join(root, entry.name));
  }
}

function removeBackup(backupPath: string): void {
  try {
    rmSync(backupPath, { force: true, recursive: true });
  } catch (cleanupError) {
    try {
      rmSync(backupPath, { force: true, recursive: true });
    } catch (retryError) {
      throw new AggregateError(
        [cleanupError, retryError],
        `verified replacement retained but affected backup cleanup failed: ${backupPath}`,
      );
    }
  }
}

function isContainedBinSymlink(
  nodeModulesRoot: string,
  directory: string,
  entryName: string,
): boolean {
  if (basename(directory) !== ".bin") return false;
  try {
    const target = realpathSync(join(directory, entryName));
    const targetRelative = relative(nodeModulesRoot, target);
    return (
      targetRelative !== "" &&
      targetRelative !== ".." &&
      !targetRelative.startsWith(`..${sep}`) &&
      !isAbsolute(targetRelative) &&
      lstatSync(target).isFile()
    );
  } catch {
    return false;
  }
}

function collectHttpCacheSemanticsVersions(
  directory: string,
  nodeModulesRoot: string,
  versions: string[],
): void {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) {
      if (!isContainedBinSymlink(nodeModulesRoot, directory, entry.name)) {
        throw new Error(`npm package contains an unsafe symlink: ${join(directory, entry.name)}`);
      }
      continue;
    }
    if (
      entry.isDirectory() &&
      (entry.name.startsWith(".http-cache-semantics.nemoclaw-stage-") ||
        entry.name.startsWith("http-cache-semantics.nemoclaw-backup-"))
    ) {
      continue;
    }
    if (!entry.isDirectory() && !entry.isFile()) {
      throw new Error(`npm package contains an unsafe member: ${join(directory, entry.name)}`);
    }
    const child = join(directory, entry.name);
    if (entry.isDirectory()) {
      collectHttpCacheSemanticsVersions(child, nodeModulesRoot, versions);
      continue;
    }
    if (entry.name !== "package.json") continue;
    const manifest = readJson(child, "npm bundled package manifest");
    if (manifest.name === "http-cache-semantics") {
      if (typeof manifest.version !== "string") {
        throw new Error("npm bundled http-cache-semantics version is invalid");
      }
      versions.push(manifest.version);
    }
  }
}

function verifyHttpCacheSemanticsManifest(manifest: JsonRecord): string {
  const version = manifest.version;
  if (
    manifest.name !== "http-cache-semantics" ||
    typeof version !== "string" ||
    !REVIEWED_HTTP_CACHE_SEMANTICS_VERSIONS.has(version) ||
    manifest.main !== "index.js" ||
    manifest.types !== "index.js" ||
    manifest.license !== "BSD-2-Clause" ||
    manifest.engines !== undefined ||
    manifest.dependencies !== undefined
  ) {
    throw new Error(
      `npm bundled http-cache-semantics identity or package contract has drifted: ${JSON.stringify({
        dependencies: manifest.dependencies,
        engines: manifest.engines,
        license: manifest.license,
        main: manifest.main,
        types: manifest.types,
        version,
      })}`,
    );
  }
  return version;
}

export type BundledNpmHttpCacheSemanticsState = Readonly<{
  httpCacheSemanticsVersion: string;
  npmVersion: string;
  state: "affected" | "fixed";
}>;

export function inspectBundledNpmHttpCacheSemantics(
  npmRoot: string,
): BundledNpmHttpCacheSemanticsState {
  const root = realDirectory(npmRoot, "npm package root");
  const npmManifest = readJson(join(root, "package.json"), "npm package manifest");
  if (npmManifest.name !== "npm" || npmManifest.version !== REVIEWED_NPM_VERSION) {
    throw new Error(`npm package identity has drifted; expected npm@${REVIEWED_NPM_VERSION}`);
  }

  const version = verifyHttpCacheSemanticsManifest(
    readJson(
      join(root, "node_modules", "http-cache-semantics", "package.json"),
      "npm bundled http-cache-semantics manifest",
    ),
  );
  const versions: string[] = [];
  const nodeModulesRoot = realDirectory(join(root, "node_modules"), "npm node_modules root");
  collectHttpCacheSemanticsVersions(nodeModulesRoot, nodeModulesRoot, versions);
  if (versions.length !== 1 || versions[0] !== version) {
    throw new Error(
      `npm bundled http-cache-semantics layout has drifted: ${JSON.stringify(versions)}`,
    );
  }

  return {
    httpCacheSemanticsVersion: version,
    npmVersion: REVIEWED_NPM_VERSION,
    state: version === FIXED_HTTP_CACHE_SEMANTICS_VERSION ? "fixed" : "affected",
  };
}

export function verifyBundledNpmHttpCacheSemantics(
  npmRoot: string,
): BundledNpmHttpCacheSemanticsState {
  const inspected = inspectBundledNpmHttpCacheSemantics(npmRoot);
  if (inspected.state !== "fixed") {
    throw new Error(
      `npm@${inspected.npmVersion} bundles affected http-cache-semantics@${inspected.httpCacheSemanticsVersion}; expected ${FIXED_HTTP_CACHE_SEMANTICS_VERSION}`,
    );
  }
  return inspected;
}

export function patchBundledNpmHttpCacheSemantics(options: {
  npmRoot: string;
  replacementRoot: string;
}): BundledNpmHttpCacheSemanticsState {
  const npmRoot = realDirectory(options.npmRoot, "npm package root");
  const replacementRoot = realDirectory(
    options.replacementRoot,
    "replacement http-cache-semantics root",
  );
  rejectUnsafeTree(replacementRoot);
  const replacementVersion = verifyHttpCacheSemanticsManifest(
    readJson(join(replacementRoot, "package.json"), "replacement http-cache-semantics manifest"),
  );
  if (replacementVersion !== FIXED_HTTP_CACHE_SEMANTICS_VERSION) {
    throw new Error(
      `replacement package must be http-cache-semantics@${FIXED_HTTP_CACHE_SEMANTICS_VERSION}`,
    );
  }

  const current = inspectBundledNpmHttpCacheSemantics(npmRoot);
  const livePath = join(npmRoot, "node_modules", "http-cache-semantics");
  if (current.state === "fixed") {
    chmodSync(realDirectory(livePath, "npm bundled http-cache-semantics root"), 0o755);
    return current;
  }
  const transactionId = `${process.pid}-${randomBytes(8).toString("hex")}`;
  const stagingRoot = mkdtempSync(join(dirname(livePath), ".http-cache-semantics.nemoclaw-stage-"));
  const stagedPath = join(stagingRoot, "replacement");
  const backupPath = `${livePath}.nemoclaw-backup-${transactionId}`;
  let rollbackRequired = false;
  try {
    cpSync(replacementRoot, stagedPath, { dereference: false, recursive: true });
    // The transaction stays private; its installed package must be readable by the sandbox.
    chmodSync(stagedPath, 0o755);
    cpSync(livePath, backupPath, {
      dereference: false,
      errorOnExist: true,
      force: false,
      preserveTimestamps: true,
      recursive: true,
    });
    rollbackRequired = true;
    rmSync(livePath, { recursive: true });
    renameSync(stagedPath, livePath);
    const fixed = verifyBundledNpmHttpCacheSemantics(npmRoot);
    rollbackRequired = false;
    removeBackup(backupPath);
    return fixed;
  } catch (error) {
    if (rollbackRequired) {
      try {
        rmSync(livePath, { force: true, recursive: true });
        renameSync(backupPath, livePath);
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          `npm bundled http-cache-semantics rollback failed; ${backupPath} retains the original tree`,
        );
      }
    }
    throw error;
  } finally {
    rmSync(stagingRoot, { force: true, recursive: true });
  }
}

export type BundledNpmHttpCacheSemanticsCommandRunner = (
  command: string,
  args: readonly string[],
) => void;

function run(command: string, args: readonly string[]): void {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 60_000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} failed: ${`${result.stdout ?? ""}${result.stderr ?? ""}`.trim()}`);
  }
}

type PreparedReplacement = Readonly<{
  cleanup: () => void;
  replacementRoot: string;
}>;

function prepareFixedHttpCacheSemanticsReplacement(
  commandRunner: BundledNpmHttpCacheSemanticsCommandRunner,
): PreparedReplacement {
  const rootDirectory = mkdtempSync(join(tmpdir(), "nemoclaw-npm-http-cache-semantics-"));
  const archivePath = join(
    rootDirectory,
    `http-cache-semantics-${FIXED_HTTP_CACHE_SEMANTICS_VERSION}.tgz`,
  );
  const replacementRoot = join(rootDirectory, "replacement");
  try {
    commandRunner("curl", [
      "--proto",
      "=https",
      "--tlsv1.2",
      "--fail",
      "--silent",
      "--show-error",
      "--output",
      archivePath,
      FIXED_HTTP_CACHE_SEMANTICS_TARBALL,
    ]);
    const descriptor = openSync(archivePath, constants.O_RDONLY | constants.O_NOFOLLOW);
    let archiveBytes: Buffer;
    try {
      if (!fstatSync(descriptor).isFile()) {
        throw new Error("http-cache-semantics replacement download must be a real file");
      }
      archiveBytes = readFileSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    const actualIntegrity = `sha512-${createHash("sha512").update(archiveBytes).digest("base64")}`;
    if (actualIntegrity !== FIXED_HTTP_CACHE_SEMANTICS_INTEGRITY) {
      throw new Error(
        `http-cache-semantics replacement integrity mismatch\nExpected: ${FIXED_HTTP_CACHE_SEMANTICS_INTEGRITY}\nActual:   ${actualIntegrity}`,
      );
    }

    mkdirSync(replacementRoot, { mode: 0o700 });
    commandRunner("tar", [
      "--extract",
      "--gzip",
      "--file",
      archivePath,
      "--directory",
      replacementRoot,
      "--strip-components=1",
      "--no-same-owner",
      "--no-same-permissions",
    ]);
    return {
      cleanup: () => rmSync(rootDirectory, { force: true, recursive: true }),
      replacementRoot,
    };
  } catch (error) {
    rmSync(rootDirectory, { force: true, recursive: true });
    throw error;
  }
}

export type BundledNpmHttpCacheSemanticsRegistryDependencies = Readonly<{
  commandRunner?: BundledNpmHttpCacheSemanticsCommandRunner;
  prepareReplacement?: (
    commandRunner: BundledNpmHttpCacheSemanticsCommandRunner,
  ) => PreparedReplacement;
}>;

export function patchBundledNpmHttpCacheSemanticsFromRegistry(
  npmRoot: string,
  dependencies: BundledNpmHttpCacheSemanticsRegistryDependencies = {},
): BundledNpmHttpCacheSemanticsState {
  const commandRunner = dependencies.commandRunner ?? run;
  const current = inspectBundledNpmHttpCacheSemantics(npmRoot);
  if (current.state === "fixed") {
    chmodSync(
      realDirectory(
        join(npmRoot, "node_modules", "http-cache-semantics"),
        "npm bundled http-cache-semantics root",
      ),
      0o755,
    );
    commandRunner("npm", ["--version"]);
    commandRunner("npx", ["--version"]);
    return current;
  }
  const prepared = (dependencies.prepareReplacement ?? prepareFixedHttpCacheSemanticsReplacement)(
    commandRunner,
  );
  try {
    const result = patchBundledNpmHttpCacheSemantics({
      npmRoot,
      replacementRoot: prepared.replacementRoot,
    });
    commandRunner("npm", ["--version"]);
    commandRunner("npx", ["--version"]);
    return result;
  } finally {
    prepared.cleanup();
  }
}

function argument(name: string): string {
  const index = process.argv.indexOf(name);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  if (!value || value.startsWith("--")) throw new Error(`${name} is required`);
  return value;
}

function isMainModule(): boolean {
  return process.argv[1] ? fileURLToPath(import.meta.url) === resolve(process.argv[1]) : false;
}

if (isMainModule()) {
  try {
    const result = patchBundledNpmHttpCacheSemanticsFromRegistry(argument("--npm-root"));
    process.stdout.write(
      `Verified npm@${result.npmVersion} bundled http-cache-semantics@${result.httpCacheSemanticsVersion}\n`,
    );
  } catch (error) {
    console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
