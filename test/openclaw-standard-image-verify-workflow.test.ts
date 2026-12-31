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

type WorkflowStep = {
  "continue-on-error"?: unknown;
  id?: string;
  if?: string;
  name?: string;
  run?: string;
  "timeout-minutes"?: number;
  with?: Record<string, unknown>;
};

type Workflow = {
  jobs?: {
    verify?: {
      "continue-on-error"?: unknown;
      steps?: WorkflowStep[];
      "timeout-minutes"?: number;
    };
  };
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
const verifyJob = workflow.jobs?.verify;
const steps = verifyJob?.steps ?? [];
const SCAN = "Scan with Trivy";
const BREW_CHECK = "Check brew install under nested Landlock";
const FINDINGS_GATE = "Reject fixable CRITICAL and HIGH findings";
const EVIDENCE_UPLOAD = "Upload Trivy evidence";

function requiredStep(name: string): WorkflowStep {
  const matches = steps.filter((step) => step.name === name);
  expect(matches, name).toHaveLength(1);
  return matches[0]!;
}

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

describe("OpenClaw standard image verify workflow checks (#108)", () => {
  it("runs the brew install check after the scan and before the findings gate", () => {
    const checks = [SCAN, BREW_CHECK, FINDINGS_GATE, EVIDENCE_UPLOAD];

    expect(steps.map((step) => step.name).filter((name) => checks.includes(name ?? ""))).toEqual(
      checks,
    );
  });

  it("runs the findings gate after a failed brew install check when the scan succeeded", () => {
    expect(requiredStep(SCAN).id).toBe("scan");
    expect(requiredStep(FINDINGS_GATE).if).toBe(
      "${{ !cancelled() && steps.scan.outcome == 'success' }}",
    );
  });

  it("stops a brew install check that hangs before the job reaches its time limit", () => {
    const jobLimit = verifyJob?.["timeout-minutes"];

    expect(jobLimit).toBe(180);
    expect(requiredStep(BREW_CHECK)["timeout-minutes"]).toBe(15);
    expect(requiredStep(BREW_CHECK)["timeout-minutes"]).toBeLessThan(jobLimit!);
  });

  it("fails the job when the scan, the brew install check, or the findings gate fails", () => {
    expect(verifyJob).not.toHaveProperty("continue-on-error");
    for (const name of [SCAN, BREW_CHECK, FINDINGS_GATE]) {
      expect(requiredStep(name), name).not.toHaveProperty("continue-on-error");
    }
    expect(requiredStep(BREW_CHECK).if).toBeUndefined();
    expect(requiredStep(BREW_CHECK).run).toBe(
      'scripts/check-brew-nested-landlock.sh "$STANDARD_IMAGE"',
    );
  });

  it("keeps the scan severity, exception file, and evidence upload", () => {
    expect(requiredStep(SCAN).with).toMatchObject({ "exit-code": "0", severity: "CRITICAL,HIGH" });
    expect(requiredStep(FINDINGS_GATE).run).toBe(
      'scripts/security/reject-fixable-trivy-findings.sh "$OUT/trivy.json" ci/trivy-standard-image-exceptions.json "$OUT" "${{ matrix.arch }}"',
    );
    expect(requiredStep(EVIDENCE_UPLOAD).if).toBe("always()");
  });
});
