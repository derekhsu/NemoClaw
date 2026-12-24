// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0
//
// OpenShell 0.1.x images ship no inference provider or default model; the
// platform attaches a provider and owns its config and credentials
// (derekhsu/NemoClaw#33). Startup must not rewrite either. Upstream returned
// config ownership to OpenClaw (#12120), so startup has no model override or
// provider reconcile left to guard; the auth-profile writer still needs its
// 0.1.x guard.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const START_SCRIPT = path.join(import.meta.dirname, "..", "scripts", "nemoclaw-start.sh");
const src = fs.readFileSync(START_SCRIPT, "utf-8");

describe("nemoclaw-start on OpenShell 0.1.x provider attachment (derekhsu/NemoClaw#33)", () => {
  // source-shape-contract: security -- Startup must never rewrite the model or provider that the OpenShell 0.1.x platform owns in openclaw.json
  it("has no startup step that rewrites the model or provider in openclaw.json", () => {
    for (const name of [
      "apply_model_override",
      "reconcile_agent_model_with_provider",
      "apply_cli_auth_to_config",
    ]) {
      expect(src, `${name} must not return to scripts/nemoclaw-start.sh`).not.toMatch(
        new RegExp(`^${name}\\(\\) \\{`, "m"),
      );
    }
    expect(src).not.toContain("NEMOCLAW_MODEL_OVERRIDE");
  });

  it("keeps the existing auth profiles", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "nemoclaw-01x-auth-"));
    const authPath = path.join(home, ".openclaw", "agents", "main", "agent", "auth-profiles.json");
    const existing = JSON.stringify({
      "platform:manual": { type: "api_key", provider: "platform" },
    });
    fs.mkdirSync(path.dirname(authPath), { recursive: true });
    fs.writeFileSync(authPath, existing);
    try {
      const result = spawnSync("bash", ["-s", "--", START_SCRIPT], {
        input: [
          "set -euo pipefail",
          `eval "$(sed -n '/^write_auth_profile() {$/,/^}$/p' "$1")"`,
          "write_auth_profile",
        ].join("\n"),
        env: {
          PATH: process.env.PATH,
          HOME: home,
          NEMOCLAW_OPENSHELL_LINE: "0.1",
          NVIDIA_INFERENCE_API_KEY: "secret",
        },
        encoding: "utf-8",
      });
      expect(result.status, result.stderr).toBe(0);
      expect(fs.readFileSync(authPath, "utf-8")).toBe(existing);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
