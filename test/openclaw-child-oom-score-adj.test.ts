// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0
//
// OpenClaw wraps each child process in a shell that raises oom_score_adj to
// 1000 unless OPENCLAW_CHILD_OOM_SCORE_ADJ is 0, off, or false. The wrapper
// reads the gateway's own environment, so the image and the start script both
// set it (#142).

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const root = path.join(import.meta.dirname, "..");
const startScript = fs.readFileSync(path.join(root, "scripts/nemoclaw-start.sh"), "utf8");
const dockerfile = fs.readFileSync(path.join(root, "Dockerfile"), "utf8");
const EXPORT_LINE = 'export OPENCLAW_CHILD_OOM_SCORE_ADJ="${OPENCLAW_CHILD_OOM_SCORE_ADJ:-0}"';

function resultingValue(initial: string | undefined): string {
  const result = spawnSync(
    "bash",
    ["-c", `${EXPORT_LINE}\nprintf '%s' "$OPENCLAW_CHILD_OOM_SCORE_ADJ"`],
    {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH ?? "",
        ...(initial === undefined ? {} : { OPENCLAW_CHILD_OOM_SCORE_ADJ: initial }),
      },
    },
  );
  expect(result.status).toBe(0);
  return result.stdout;
}

describe("OpenClaw child oom_score_adj opt-out (#142)", () => {
  // source-shape-contract: compatibility -- The gateway reads this variable from its own environment, so the image default and the start path must both carry it.
  it("sets the opt-out in the image and before the start script launches the gateway", () => {
    expect(dockerfile).toMatch(/^ENV OPENCLAW_CHILD_OOM_SCORE_ADJ=0$/mu);
    const exportAt = startScript.indexOf(EXPORT_LINE);
    expect(exportAt).toBeGreaterThan(0);
    expect(exportAt).toBeLessThan(startScript.indexOf("launch_openclaw_gateway_process()"));
  });

  it("defaults to 0 when the platform leaves the variable unset or empty", () => {
    expect(resultingValue(undefined)).toBe("0");
    expect(resultingValue("")).toBe("0");
  });

  it("keeps a value that the operator set explicitly", () => {
    expect(resultingValue("off")).toBe("off");
    expect(resultingValue("1")).toBe("1");
  });
});
