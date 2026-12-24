// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0
//
// The manual image build workflow runs only in this fork. It must refuse a
// NVIDIA destination before it builds anything, and a failed build must fail
// the job.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";
import YAML from "yaml";

type Step = { name?: string; run?: string; uses?: string };
type Workflow = {
  jobs?: Record<string, { if?: string; env?: Record<string, string>; steps?: Step[] }>;
};

const workflowText = fs.readFileSync(
  path.join(import.meta.dirname, "..", ".github", "workflows", "image-build.yaml"),
  "utf8",
);
const workflow = YAML.parse(workflowText) as Workflow;
const job = workflow.jobs?.["build-image"];
const steps = job?.steps ?? [];

function step(name: string): Step {
  const found = steps.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`image-build.yaml is missing '${name}'`);
  return found;
}

function runValidation(tag: string, push: boolean) {
  return spawnSync("bash", ["-c", step("Validate the image destination").run ?? ""], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", INPUT_TAG: tag, INPUT_PUSH: String(push) },
  });
}

describe("Manual image build workflow", () => {
  // source-shape-contract: security -- The manual build must reject a NVIDIA destination before any build or checkout step runs.
  it("runs only in the fork and validates the destination before checkout", () => {
    expect(job?.if).toBe("github.repository == 'derekhsu/NemoClaw'");
    expect(steps[0]?.name).toBe("Validate the image destination");
  });

  // source-shape-contract: security -- Workflow inputs must not be interpolated into shell text.
  it("passes workflow inputs through environment variables, not into shell text", () => {
    for (const candidate of steps) expect(candidate.run ?? "").not.toContain("${{");
    expect(Object.keys(job?.env ?? {}).sort()).toEqual([
      "INPUT_AGENT",
      "INPUT_BASE_IMAGE",
      "INPUT_PUSH",
      "INPUT_TAG",
    ]);
  });

  it.each([
    "ghcr.io/nvidia/nemoclaw/sandbox:1",
    "ghcr.io/NVIDIA/nemoclaw/sandbox:1",
    "nvcr.io/nvidia/nemoclaw:1",
  ])("rejects the NVIDIA destination %s with or without a push", (tag) => {
    expect(runValidation(tag, false).status).toBe(1);
    expect(runValidation(tag, true).status).toBe(1);
  });

  it("accepts a push only to the fork namespace", () => {
    expect(runValidation("ghcr.io/derekhsu/nemoclaw-sandbox:1", true).status).toBe(0);
    expect(runValidation("ghcr.io/someone-else/image:1", true).status).toBe(1);
    expect(runValidation("registry.example.com/image:1", true).status).toBe(1);
  });

  it("allows a local build with a non-NVIDIA tag", () => {
    expect(runValidation("local/test:1", false).status).toBe(0);
  });

  it("fails the job when the build fails and checks the metadata it uploads", () => {
    const run = step("Build image metadata").run ?? "";
    expect(run).toMatch(/^set -euo pipefail$/mu);
    expect(run).toContain("| tee image-build.json");
    expect(run).toContain("sys.exit(0 if isinstance(data, dict)");
    const pipeline = spawnSync("bash", ["-c", "set -euo pipefail; false | tee /dev/null"]);
    expect(pipeline.status).toBe(1);
  });
});
