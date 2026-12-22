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

type Step = { name?: string; uses?: string; run?: string; if?: string };
type Workflow = {
  on?: Record<string, { branches?: string[]; paths?: string[] } | null>;
  jobs?: Record<string, { steps?: Step[] }>;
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

const steps = workflow.jobs?.verify?.steps ?? [];
const stepIndex = (name: string): number => steps.findIndex((step) => step.name === name);
const swapStep = steps[stepIndex("Add 8 GiB swap")];
const buildStep = steps[stepIndex("Build standard image")];
const buildRun = buildStep?.run ?? "";

const imageDependencyFiles = [
  "agents/openclaw/openclaw-runtime/package.json",
  "agents/openclaw/openclaw-runtime/package-lock.json",
  "agents/openclaw/mcporter-runtime/package.json",
  "agents/openclaw/mcporter-runtime/package-lock.json",
  "nemoclaw/package-lock.json",
];

describe("OpenClaw standard image verify workflow paths", () => {
  it.each(imageDependencyFiles)("starts for a pull request that changes %s (#36)", (file) => {
    expect(pullRequestPaths).toContain(file);
  });

  it("names only files that exist in the repository (#36)", () => {
    for (const file of imageDependencyFiles) {
      expect(fs.existsSync(path.join(repoRoot, file)), file).toBe(true);
    }
  });
});

// The standard build stopped after "exporting layers" with no error message (#141).
// The swap and the sampler record evidence and add memory; they must not hide a
// failed build.
describe("OpenClaw standard image verify workflow build step", () => {
  it("adds 8 GiB swap before the standard build and fails when it cannot", () => {
    expect(stepIndex("Add 8 GiB swap")).toBeGreaterThan(stepIndex("Build base image"));
    expect(stepIndex("Add 8 GiB swap")).toBeLessThan(stepIndex("Build standard image"));
    const run = swapStep?.run ?? "";
    expect(run).toContain("set -euo pipefail");
    expect(run).toContain("fallocate -l 8G");
    expect(run).toContain("chmod 600");
    expect(run).toContain("mkswap");
    expect(run).toContain("swapon");
    expect(run).toContain("swapon --show");
    expect(run).toContain("free -m");
    expect(run).toContain("exit 1");
    expect(run).not.toMatch(/(fallocate|chmod|mkswap|swapon "\$swapfile")[^\n]*\|\|/);
    expect(swapStep?.if).toBeUndefined();
  });

  it("builds with docker buildx build and the same inputs as before", () => {
    expect(buildStep?.uses).toBeUndefined();
    expect(buildRun).toContain("set -euo pipefail");
    for (const arg of [
      "--file Dockerfile",
      '--platform "linux/${{ matrix.arch }}"',
      '--build-arg "BASE_IMAGE=${BASE_IMAGE}"',
      "--build-arg NEMOCLAW_OPENSHELL_LINE=0.1",
      '--tag "$STANDARD_IMAGE"',
      "--load",
    ]) {
      expect(buildRun, arg).toContain(arg);
    }
    expect(buildRun).toMatch(/docker buildx build[\s\S]*\n\s+\.\s*$/);
    expect(buildRun).not.toContain("--push");
  });

  it("samples memory, swap, disk, and process names every 5 seconds while building", () => {
    expect(buildRun).toContain("sampler &");
    expect(buildRun).toContain("sleep 5");
    expect(buildRun).toContain("free -m");
    expect(buildRun).toContain("df -h /");
    expect(buildRun).toContain("ps -eo comm=,rss= --sort=-rss | head -n 5");
    expect(buildRun).toContain("docker system df");
    expect(buildRun).toContain("tick % 12");
    expect(buildRun).toContain('trap \'kill "$sampler_pid"');
    // Names only: no command lines or environments.
    expect(buildRun).not.toMatch(/ps [^\n]*(args|cmd|command|e\b|eww)/);
    expect(buildRun).not.toContain("/proc/");
  });

  it("keeps a sampler failure from failing the build and a build failure from passing", () => {
    // The sampler turns off errexit in its own background shell.
    expect(buildRun).toMatch(/sampler\(\) \{\s*set \+e/);
    // The build is the last command, so its exit code is the step's exit code.
    const afterBuild = buildRun.slice(buildRun.indexOf("docker buildx build"));
    expect(afterBuild).not.toMatch(/\|\||;\s*true|\|\s*tee/);
    expect(buildStep?.if).toBeUndefined();
  });
});
