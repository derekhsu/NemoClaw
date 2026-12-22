// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0
//
// The fork pull request workflow skips a short, reviewed list of test files that
// need things the fork does not have. Each entry names one existing file and a
// reason, so a rename cannot leave a silent, ineffective exclusion.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";
import YAML from "yaml";

type Exclusion = { file: string; reason: string };
type Step = { name?: string; run?: string };
type Workflow = { jobs?: Record<string, { steps?: Step[] }> };

const root = path.join(import.meta.dirname, "../..");
const exclusions = JSON.parse(
  fs.readFileSync(path.join(root, "ci/fork-pr-test-exclusions.json"), "utf8"),
) as Exclusion[];
const workflow = YAML.parse(
  fs.readFileSync(path.join(root, ".github/workflows/fork-pr.yaml"), "utf8"),
) as Workflow;
const testStep = (workflow.jobs?.tests?.steps ?? []).find((step) =>
  step.name?.startsWith("Run tests"),
);

describe("Fork pull request test exclusions", () => {
  it("names five exact test files with a reason each, without wildcards", () => {
    expect(exclusions).toHaveLength(5);
    for (const { file, reason } of exclusions) {
      expect(file).toMatch(/^test\/[\w./-]+\.test\.ts$/u);
      expect(reason.length).toBeGreaterThan(20);
    }
    expect(new Set(exclusions.map(({ file }) => file)).size).toBe(exclusions.length);
  });

  it("lists only files that exist", () => {
    const missing = exclusions.filter(({ file }) => !fs.existsSync(path.join(root, file)));
    expect(missing).toEqual([]);
  });

  // source-shape-contract: compatibility -- The workflow must read the reviewed exclusion file and stop when a listed file is missing.
  it("makes the workflow read the list and fail when a listed file is missing", () => {
    const run = testStep?.run ?? "";
    expect(run).toContain("ci/fork-pr-test-exclusions.json");
    const check =
      /while IFS= read -r excluded; do\n[\s\S]*?\ndone < "\$RUNNER_TEMP\/excluded\.txt"/u.exec(
        run,
      )?.[0];
    expect(check).toBeDefined();

    const temp = fs.mkdtempSync(path.join(root, "node_modules", ".fork-pr-exclusions-"));
    try {
      fs.writeFileSync(path.join(temp, "excluded.txt"), "test/does-not-exist.test.ts\n");
      const result = spawnSync("bash", ["-c", `set -euo pipefail\n${check}`], {
        cwd: root,
        encoding: "utf8",
        env: { PATH: process.env.PATH ?? "", RUNNER_TEMP: temp },
      });
      expect(result.status).toBe(1);
      expect(result.stdout).toContain("Excluded test file does not exist");
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
});
