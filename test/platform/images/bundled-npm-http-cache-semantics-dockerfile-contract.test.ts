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
  dockerfileInstructions,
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

describe("Hermes 0.1.x npm http-cache-semantics and Debian security updates", () => {
  const base = fs.readFileSync(path.join(repoRoot, "agents/hermes-01x/Dockerfile.base"), "utf8");
  const final = fs.readFileSync(path.join(repoRoot, "agents/hermes-01x/Dockerfile"), "utf8");
  const patch = "scripts/lib/patch-bundled-npm-http-cache-semantics.mts";
  const instructionWith = (source: string, needle: string): string => {
    const matches = dockerfileInstructions(source).filter((entry) => entry.body.includes(needle));
    expect(matches, needle).toHaveLength(1);
    return matches[0].body;
  };

  // source-shape-contract: security -- Both 0.1.x images must carry the reviewed patch script so a stale base cannot restore the affected package
  it("copies the shared patch into the base and the final image", () => {
    expect(base).toContain(patch);
    expect(final).toContain(patch);
  });

  // source-shape-contract: security -- The patch must follow the npm upgrade and share an existing RUN so the 0.1.x image keeps its layer budget
  it("runs the patch after the npm upgrade, in the existing ip-address step", () => {
    const step = instructionWith(base, "node /scripts/lib/patch-bundled-npm-ip-address.mts");
    expect(step.indexOf("patch-bundled-npm-ip-address.mts")).toBeLessThan(
      step.indexOf("patch-bundled-npm-http-cache-semantics.mts"),
    );
    expect(base.indexOf("node /scripts/upgrade-bundled-npm.mts")).toBeLessThan(
      base.indexOf("node /scripts/lib/patch-bundled-npm-http-cache-semantics.mts"),
    );
  });

  // source-shape-contract: security -- The final image must repeat the npm-private fix so an older base cannot ship the affected package
  it("reasserts the patch in the final image after the ip-address fix", () => {
    const step = instructionWith(final, "patch-bundled-npm-http-cache-semantics.mts \\");
    expect(step.indexOf("patch-bundled-npm-ip-address.mts")).toBeLessThan(
      step.indexOf("patch-bundled-npm-http-cache-semantics.mts"),
    );
  });

  // source-shape-contract: security -- The base must install the reviewed Debian security versions that close the scanned high findings
  it("pins the three Debian security updates in the base apt install", () => {
    for (const spec of [
      "libzstd1=1.5.7+dfsg-1+deb13u1",
      "login.defs=1:4.17.5-0+deb13u1",
      "passwd=1:4.17.5-0+deb13u1",
    ]) {
      expect(base, spec).toContain(`        ${spec} \\`);
    }
  });
});
