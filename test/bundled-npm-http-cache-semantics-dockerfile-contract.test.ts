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
} from "../scripts/lib/patch-bundled-npm-http-cache-semantics.mts";
import { REVIEWED_NPM_VERSION as UPGRADED_NPM_VERSION } from "../scripts/upgrade-bundled-npm.mts";
import { requireSingleReviewedDockerfileRunCommand } from "./helpers/dockerfile-run-commands";

const repoRoot = path.resolve(import.meta.dirname, "..");
const copyInstruction =
  "COPY scripts/lib/patch-bundled-npm-http-cache-semantics.mts /scripts/lib/patch-bundled-npm-http-cache-semantics.mts";
const npmRootArguments = ["--npm-root", "/usr/local/lib/node_modules/npm"] as const;

function readDockerfile(file: string): string {
  return fs.readFileSync(path.join(repoRoot, file), "utf8");
}

describe("bundled npm http-cache-semantics image remediation contract (#108)", () => {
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

  it("patches the reviewed npm tree after upgrading it in the OpenClaw base image", () => {
    const source = readDockerfile("Dockerfile.base");
    const copy = source.indexOf(copyInstruction);
    const upgrade = requireSingleReviewedDockerfileRunCommand(
      source,
      "node /scripts/upgrade-bundled-npm.mts",
      npmRootArguments,
    ).commandStart;
    const ipAddressPatch = requireSingleReviewedDockerfileRunCommand(
      source,
      "node /scripts/lib/patch-bundled-npm-ip-address.mts",
      npmRootArguments,
    ).commandStart;
    const httpCacheSemanticsPatch = requireSingleReviewedDockerfileRunCommand(
      source,
      "node /scripts/lib/patch-bundled-npm-http-cache-semantics.mts",
      npmRootArguments,
    );

    expect(copy).toBeGreaterThanOrEqual(0);
    expect(upgrade).toBeGreaterThan(copy);
    expect(ipAddressPatch).toBeGreaterThan(upgrade);
    expect(httpCacheSemanticsPatch.commandStart).toBeGreaterThan(ipAddressPatch);
  });

  it("reasserts the private package fix in the OpenClaw sandbox image", () => {
    const source = readDockerfile("Dockerfile");
    const copy = source.indexOf(copyInstruction);
    const ipAddressPatch = requireSingleReviewedDockerfileRunCommand(
      source,
      "node --experimental-strip-types /scripts/lib/patch-bundled-npm-ip-address.mts",
      npmRootArguments,
    ).commandStart;
    const httpCacheSemanticsPatch = requireSingleReviewedDockerfileRunCommand(
      source,
      "node --experimental-strip-types /scripts/lib/patch-bundled-npm-http-cache-semantics.mts",
      npmRootArguments,
    );

    expect(copy).toBeGreaterThanOrEqual(0);
    expect(ipAddressPatch).toBeGreaterThan(copy);
    expect(httpCacheSemanticsPatch.commandStart).toBeGreaterThan(ipAddressPatch);
  });
});
