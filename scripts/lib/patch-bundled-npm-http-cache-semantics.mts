#!/usr/bin/env node

// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import { chmodSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  type JsonObject,
  type BundledNpmCommandRunner,
  type PreparedBundledReplacement,
  replaceBundledPackage,
  reconcileBundledPackageBackup,
  restoreMissingBundledPackage,
  prepareBundledPackageReplacement,
  remediateBundledPackageFromRegistry,
  runBundledNpmCommand,
  collectBundledPackageVersions,
  readJsonObject as readJson,
  rejectUnsafePackageTree,
  requireRealDirectory as realDirectory,
} from "./bundled-npm-package.mts";
import { REVIEWED_NPM_VERSION } from "./reviewed-npm-identity.mts";

export { REVIEWED_NPM_VERSION };

export const AFFECTED_HTTP_CACHE_SEMANTICS_VERSION = "4.2.0";
export const FIXED_HTTP_CACHE_SEMANTICS_VERSION = "4.3.0";
export const FIXED_HTTP_CACHE_SEMANTICS_INTEGRITY =
  "sha512-M5t5LlJpS1UHMjvwRQVdFHvPISGeLAxNcrWuJkeGh0KxsqCHZ1O3NXZU/8x7cD0BDcGW8kapxMKTvwlqrNkHkA==";
export const FIXED_HTTP_CACHE_SEMANTICS_TARBALL =
  "https://registry.npmjs.org/http-cache-semantics/-/http-cache-semantics-4.3.0.tgz";

const REVIEWED_HTTP_CACHE_SEMANTICS_VERSIONS = new Set([
  AFFECTED_HTTP_CACHE_SEMANTICS_VERSION,
  FIXED_HTTP_CACHE_SEMANTICS_VERSION,
]);

function verifyHttpCacheSemanticsManifest(manifest: JsonObject): string {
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

function inspectNpmVersion(root: string): string {
  const npmManifest = readJson(join(root, "package.json"), "npm package manifest");
  if (npmManifest.name !== "npm" || npmManifest.version !== REVIEWED_NPM_VERSION) {
    throw new Error(`npm package identity has drifted; expected npm@${REVIEWED_NPM_VERSION}`);
  }

  return REVIEWED_NPM_VERSION;
}

export function inspectBundledNpmHttpCacheSemantics(
  npmRoot: string,
): BundledNpmHttpCacheSemanticsState {
  const root = realDirectory(npmRoot, "npm package root");
  const npmVersion = inspectNpmVersion(root);

  const version = verifyHttpCacheSemanticsManifest(
    readJson(
      join(root, "node_modules", "http-cache-semantics", "package.json"),
      "npm bundled http-cache-semantics manifest",
    ),
  );
  const nodeModulesRoot = realDirectory(join(root, "node_modules"), "npm node_modules root");
  const versions = collectBundledPackageVersions({
    ignoredDirectoryPrefixes: [
      ".http-cache-semantics.nemoclaw-stage-",
      "http-cache-semantics.nemoclaw-backup-",
    ],
    nodeModulesRoot,
    packageName: "http-cache-semantics",
  });
  if (versions.length !== 1 || versions[0] !== version) {
    throw new Error(
      `npm bundled http-cache-semantics layout has drifted: ${JSON.stringify(versions)}`,
    );
  }

  return {
    httpCacheSemanticsVersion: version,
    npmVersion,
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
  rejectUnsafePackageTree(replacementRoot, "replacement http-cache-semantics package");
  const replacementVersion = verifyHttpCacheSemanticsManifest(
    readJson(join(replacementRoot, "package.json"), "replacement http-cache-semantics manifest"),
  );
  if (replacementVersion !== FIXED_HTTP_CACHE_SEMANTICS_VERSION) {
    throw new Error(
      `replacement package must be http-cache-semantics@${FIXED_HTTP_CACHE_SEMANTICS_VERSION}`,
    );
  }

  const current = inspectForPatch(npmRoot);
  if (current.state === "fixed") return current;

  return replaceBundledPackage({
    npmRoot,
    packageName: "http-cache-semantics",
    replacementRoot,
    verify: verifyReadableBundledNpmHttpCacheSemantics,
  });
}

export type BundledNpmHttpCacheSemanticsCommandRunner = BundledNpmCommandRunner;

type PreparedReplacement = PreparedBundledReplacement;

function prepareFixedHttpCacheSemanticsReplacement(
  commandRunner: BundledNpmHttpCacheSemanticsCommandRunner,
): PreparedReplacement {
  return prepareBundledPackageReplacement({
    packageName: "http-cache-semantics",
    version: FIXED_HTTP_CACHE_SEMANTICS_VERSION,
    integrity: FIXED_HTTP_CACHE_SEMANTICS_INTEGRITY,
    tarball: FIXED_HTTP_CACHE_SEMANTICS_TARBALL,
    offline: false,
    commandRunner,
  });
}

function verifyReadableBundledNpmHttpCacheSemantics(
  npmRoot: string,
): BundledNpmHttpCacheSemanticsState {
  const fixed = verifyBundledNpmHttpCacheSemantics(npmRoot);
  // Keep the installed package readable while the replacement transaction stays private.
  chmodSync(
    realDirectory(
      join(npmRoot, "node_modules", "http-cache-semantics"),
      "npm bundled http-cache-semantics root",
    ),
    0o755,
  );
  return fixed;
}

function inspectForPatch(npmRoot: string): BundledNpmHttpCacheSemanticsState {
  const root = realDirectory(npmRoot, "npm package root");
  inspectNpmVersion(root);
  const recovery = {
    npmRoot: root,
    packageName: "http-cache-semantics" as const,
    verifyBackup(manifest: JsonObject) {
      const affectedVersion = AFFECTED_HTTP_CACHE_SEMANTICS_VERSION;
      if (verifyHttpCacheSemanticsManifest(manifest) !== affectedVersion)
        throw new Error("retained backup identity has drifted");
    },
  };
  restoreMissingBundledPackage(recovery);
  const current = inspectBundledNpmHttpCacheSemantics(root);
  reconcileBundledPackageBackup({ ...recovery, fixed: current.state === "fixed" });
  if (current.state === "fixed") return verifyReadableBundledNpmHttpCacheSemantics(root);
  return current;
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
  const current = inspectForPatch(npmRoot);
  return remediateBundledPackageFromRegistry({
    current,
    commandRunner: dependencies.commandRunner ?? runBundledNpmCommand,
    prepareReplacement:
      dependencies.prepareReplacement ?? prepareFixedHttpCacheSemanticsReplacement,
    patch: (replacementRoot) => patchBundledNpmHttpCacheSemantics({ npmRoot, replacementRoot }),
    verifyCommands(runner) {
      runner("npm", ["--version"]);
      runner("npx", ["--version"]);
    },
  });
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
