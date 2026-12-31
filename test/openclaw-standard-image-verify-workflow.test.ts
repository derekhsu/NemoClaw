// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0
//
// The OpenClaw standard image verify workflow scans the image with Trivy for
// pull requests (#19). A pull request that changes only a dependency lockfile
// copied into the image must still start that scan (#36).

import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";
import YAML from "yaml";

type Workflow = {
  on?: Record<string, { branches?: string[]; paths?: string[] } | null>;
};

const repoRoot = path.resolve(import.meta.dirname, "..");
const workflowPath = path.join(
  repoRoot,
  ".github",
  "workflows",
  "openclaw-standard-image-verify.yaml",
);
const workflow = YAML.parse(fs.readFileSync(workflowPath, "utf8")) as Workflow;
const pullRequestPaths = workflow.on?.pull_request?.paths ?? [];

const imageDependencyFiles = [
  "agents/openclaw/openclaw-runtime/package.json",
  "agents/openclaw/openclaw-runtime/package-lock.json",
  "agents/openclaw/mcporter-runtime/package.json",
  "agents/openclaw/mcporter-runtime/package-lock.json",
  "nemoclaw-blueprint/openclaw-plugins/eas-turn-context/**",
  "nemoclaw/package-lock.json",
];

describe("OpenClaw standard image verify workflow paths", () => {
  it.each(imageDependencyFiles)("starts for a pull request that changes %s (#36)", (file) => {
    expect(pullRequestPaths).toContain(file);
  });

  it("names only files that exist in the repository (#36)", () => {
    for (const file of imageDependencyFiles) {
      expect(fs.existsSync(path.join(repoRoot, file.replace("/**", ""))), file).toBe(true);
    }
  });
});
