// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";
import {
  FIXED_HTTP_CACHE_SEMANTICS_INTEGRITY,
  FIXED_HTTP_CACHE_SEMANTICS_TARBALL,
  FIXED_HTTP_CACHE_SEMANTICS_VERSION,
  REVIEWED_NPM_VERSION,
} from "../../../scripts/lib/patch-bundled-npm-http-cache-semantics.mts";
import { REVIEWED_NPM_VERSION as UPGRADED_NPM_VERSION } from "../../../scripts/upgrade-bundled-npm.mts";
import {
  requireDockerfileCopySources,
  requireReviewedDockerfileRunCommands,
  requireSingleDockerfileCopySource,
  requireSingleReviewedDockerfileRunCommand,
} from "../../helpers/dockerfile-run-commands";

const repoRoot = path.resolve(import.meta.dirname, "../../..");
// Only the OpenClaw images carry this patch. Other agent images are tracked separately.
const baseDockerfiles = ["Dockerfile.base"] as const;
const finalDockerfiles = ["Dockerfile"] as const;
const copySource = "scripts/lib/patch-bundled-npm-http-cache-semantics.mts";
const copyDestination = "/scripts/lib/patch-bundled-npm-http-cache-semantics.mts";
const patchCommand = "node /scripts/lib/patch-bundled-npm-http-cache-semantics.mts";
const npmRootArguments = ["--npm-root", "/usr/local/lib/node_modules/npm"] as const;
const managedTarArguments = [...npmRootArguments, "--managed"] as const;
const tarPatchArgumentsByDockerfile = { Dockerfile: managedTarArguments } as const;
const tarPatchCountByDockerfile = { Dockerfile: 2 } as const;

describe("bundled npm http-cache-semantics image remediation contract", () => {
  it("binds the replacement to the reviewed npm and registry artifact", () => {
    expect(REVIEWED_NPM_VERSION).toBe(UPGRADED_NPM_VERSION);
    expect(REVIEWED_NPM_VERSION).toBe("12.0.2");
    expect(FIXED_HTTP_CACHE_SEMANTICS_VERSION).toBe("4.3.0");
    expect(FIXED_HTTP_CACHE_SEMANTICS_INTEGRITY).toBe(
      "sha512-M5t5LlJpS1UHMjvwRQVdFHvPISGeLAxNcrWuJkeGh0KxsqCHZ1O3NXZU/8x7cD0BDcGW8kapxMKTvwlqrNkHkA==",
    );
    expect(FIXED_HTTP_CACHE_SEMANTICS_TARBALL).toBe(
      "https://registry.npmjs.org/http-cache-semantics/-/http-cache-semantics-4.3.0.tgz",
    );
  });

  it.each(baseDockerfiles)("patches the reviewed npm tree after upgrading it in %s", (file) => {
    const source = fs.readFileSync(path.join(repoRoot, file), "utf8");
    const copy = requireSingleDockerfileCopySource(source, copySource, copyDestination).start;
    const upgrade = requireSingleReviewedDockerfileRunCommand(
      source,
      "node /scripts/upgrade-bundled-npm.mts",
      npmRootArguments,
    ).commandStart;
    const patch = requireSingleReviewedDockerfileRunCommand(source, patchCommand, npmRootArguments);

    expect(copy, file).toBeGreaterThanOrEqual(0);
    expect(upgrade, file).toBeGreaterThan(copy);
    expect(patch.commandStart, file).toBeGreaterThan(upgrade);
  });

  it.each(finalDockerfiles)("reasserts the private package fix in the completed %s", (file) => {
    const source = fs.readFileSync(path.join(repoRoot, file), "utf8");
    const copy = requireDockerfileCopySources(
      source,
      copySource,
      copyDestination,
      tarPatchCountByDockerfile[file],
    ).at(-1)!.start;
    const tarPatches = requireReviewedDockerfileRunCommands(
      source,
      "node /scripts/patch-bundled-npm-tar.mts",
      tarPatchArgumentsByDockerfile[file],
      tarPatchCountByDockerfile[file],
    );
    const tarPatch = tarPatches.at(-1)!.commandStart;
    const bracePatches = requireReviewedDockerfileRunCommands(
      source,
      "node /scripts/patch-bundled-npm-brace-expansion.mts",
      npmRootArguments,
      tarPatchCountByDockerfile[file],
    );
    const bracePatch = bracePatches.at(-1)!.commandStart;
    const ipAddressPatches = requireReviewedDockerfileRunCommands(
      source,
      patchCommand,
      npmRootArguments,
      tarPatchCountByDockerfile[file],
    );
    const ipAddressPatch = ipAddressPatches.at(-1)!;

    expect(tarPatch, file).toBeGreaterThan(copy);
    expect(bracePatch, file).toBeGreaterThan(tarPatch);
    expect(ipAddressPatch.commandStart, file).toBeGreaterThan(bracePatch);
  });
});
