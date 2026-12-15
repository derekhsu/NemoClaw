// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0
//
// OpenShell 0.1.x images ship no inference provider or default model; the
// platform attaches a provider and owns its config and credentials
// (derekhsu/NemoClaw#33). Startup must not rewrite either.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const START_SCRIPT = path.join(import.meta.dirname, "..", "scripts", "nemoclaw-start.sh");
const src = fs.readFileSync(START_SCRIPT, "utf-8");

function extractShellFunction(name: string): string {
  const match = src.match(new RegExp(`${name}\\(\\) \\{([\\s\\S]*?)^\\}`, "m"));
  expect(match, `Expected ${name} in scripts/nemoclaw-start.sh`).not.toBeNull();
  return `${name}() {${match?.[1] ?? ""}\n}`;
}

function runApplyModelOverride(env: Record<string, string>, initialConfig: object) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nemoclaw-01x-model-override-"));
  const openclawDir = path.join(root, ".openclaw");
  fs.mkdirSync(openclawDir, { recursive: true });
  const configPath = path.join(openclawDir, "openclaw.json");
  const hashPath = path.join(openclawDir, ".config-hash");
  fs.writeFileSync(configPath, JSON.stringify(initialConfig));
  fs.writeFileSync(hashPath, "oldhash\n");
  fs.chmodSync(openclawDir, 0o2770);
  fs.chmodSync(configPath, 0o660);
  fs.chmodSync(hashPath, 0o660);

  const helperFns = [
    extractShellFunction("openclaw_config_dir_owner"),
    extractShellFunction("prepare_openclaw_config_for_write"),
    extractShellFunction("restore_openclaw_config_after_write"),
  ]
    .join("\n")
    .replaceAll("/sandbox", root);
  const fn = extractShellFunction("apply_model_override").replaceAll("/sandbox", root);
  const wrapper = [
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    "id() { echo 0; }",
    "chown() { return 0; }",
    `stat() { if [ "$1" = "-c" ] && [ "$2" = "%U" ] && [ "$3" = ${JSON.stringify(openclawDir)} ]; then echo sandbox; return 0; fi; command stat "$@"; }`,
    'relax_config_for_write() { chmod 644 "$@"; }',
    'lock_config_after_write() { chmod 444 "$@"; }',
    helperFns,
    fn,
    "apply_model_override",
  ].join("\n");
  const script = path.join(root, "run.sh");
  fs.writeFileSync(script, wrapper, { mode: 0o700 });
  const result = spawnSync("bash", [script], {
    encoding: "utf-8",
    env: { ...process.env, ...env },
  });
  const config = JSON.parse(fs.readFileSync(configPath, "utf-8"));
  const hash = fs.readFileSync(hashPath, "utf-8");
  fs.rmSync(root, { recursive: true, force: true });
  return { result, config, hash };
}

describe("nemoclaw-start on OpenShell 0.1.x provider attachment (derekhsu/NemoClaw#33)", () => {
  it("does not change the config or its hash before or after the platform attaches a provider", () => {
    const overrides = {
      NEMOCLAW_OPENSHELL_LINE: "0.1",
      NEMOCLAW_MODEL_OVERRIDE: "new-model",
      NEMOCLAW_INFERENCE_API_OVERRIDE: "anthropic-messages",
    };
    const imageConfig = { agents: { defaults: {} }, models: { providers: {} } };
    const attachedConfig = {
      agents: { defaults: { model: { primary: "platform/model-a" } } },
      models: {
        providers: {
          platform: {
            api: "openai-completions",
            apiKey: "${PLATFORM_API_KEY}",
            models: [{ id: "model-a", name: "model-a" }],
          },
        },
      },
    };
    for (const initialConfig of [imageConfig, attachedConfig]) {
      const { result, config, hash } = runApplyModelOverride(overrides, initialConfig);
      expect(result.status, result.stderr).toBe(0);
      expect(config).toEqual(initialConfig);
      expect(hash).toBe("oldhash\n");
    }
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
