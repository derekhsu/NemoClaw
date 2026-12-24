// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0
//
// OpenShell 0.1.x images get their inference provider from the platform at
// runtime, so the generated openclaw.json ships no provider, API key, or
// default model (derekhsu/NemoClaw#33).

import { describe, expect, it } from "vitest";

import { buildConfig } from "../scripts/generate-openclaw-config.mts";
import { baseOpenClawGenerationEnv } from "./helpers/openclaw-env-fixture";

const STRUCTURED_TOOL_SEARCH = { mode: "tools", searchDefaultLimit: 8, maxSearchLimit: 20 };
const SAFEGUARD_COMPACTION = {
  mode: "safeguard",
  timeoutSeconds: 120,
  recentTurnsPreserve: 1,
  qualityGuard: { enabled: true, maxRetries: 0 },
  notifyUser: true,
};

/** The Dockerfile defaults the published standard image is built with. */
function imageDefaultEnv(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    ...baseOpenClawGenerationEnv(),
    NEMOCLAW_MODEL: "nvidia/nemotron-3-super-120b-a12b",
    NEMOCLAW_PROVIDER_KEY: "inference",
    NEMOCLAW_PRIMARY_MODEL_REF: "inference/nvidia/nemotron-3-super-120b-a12b",
    NEMOCLAW_INFERENCE_BASE_URL: "https://inference.local/v1",
    NEMOCLAW_INFERENCE_API: "openai-completions",
    NEMOCLAW_OPENCLAW_MANAGED_PROXY: "0",
    ...overrides,
  };
}

function extraAgent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "research",
    workspace: "/sandbox/.openclaw/workspace-research",
    agentDir: "/sandbox/.openclaw/agents/research",
    tools: { profile: "minimal", allow: ["read"], deny: ["exec"] },
    ...overrides,
  };
}

function extraAgentsB64(payload: unknown): string {
  return Buffer.from(JSON.stringify(payload)).toString("base64");
}

describe("OpenClaw config for OpenShell 0.1.x provider attachment (#33)", () => {
  it("keeps the inference.local provider and default model on the 0.0.x line", () => {
    const config = buildConfig(imageDefaultEnv());

    expect(config.models.providers.inference).toMatchObject({
      baseUrl: "https://inference.local/v1",
      apiKey: "unused",
    });
    expect(config.agents.defaults.model).toEqual({
      primary: "inference/nvidia/nemotron-3-super-120b-a12b",
    });
    expect(config.tools.toolSearch).toBe(false);
    expect(config.agents.defaults.compaction).toEqual(SAFEGUARD_COMPACTION);
  });

  it.each(["0.0", "0.1"])(
    "closes idle MCP sessions after ten minutes without baking an MCP server on the %s line (#142)",
    (line) => {
      const config = buildConfig(imageDefaultEnv({ NEMOCLAW_OPENSHELL_LINE: line }));

      expect(config.mcp).toEqual({ sessionIdleTtlMs: 600000 });
    },
  );

  it("ships no provider, API key, or default model on the 0.1.x line", () => {
    const config = buildConfig(imageDefaultEnv({ NEMOCLAW_OPENSHELL_LINE: "0.1" }));

    expect(config.models).toBeUndefined();
    expect(config.agents.defaults.model).toBeUndefined();
    expect(JSON.stringify(config)).not.toContain("inference.local");
    expect(JSON.stringify(config)).not.toContain('"unused"');
  });

  it("keeps the Tool Search and compaction values the 0.0.x default image used", () => {
    const legacy = buildConfig(imageDefaultEnv());
    const attached = buildConfig(imageDefaultEnv({ NEMOCLAW_OPENSHELL_LINE: "0.1" }));

    expect(attached.tools.toolSearch).toBe(legacy.tools.toolSearch);
    expect(attached.agents.defaults.compaction).toEqual(legacy.agents.defaults.compaction);
  });

  it("applies no model-specific setup on the 0.1.x line", () => {
    const kimi = {
      NEMOCLAW_MODEL: "moonshotai/kimi-k2.6",
      NEMOCLAW_PRIMARY_MODEL_REF: "inference/moonshotai/kimi-k2.6",
    };
    const legacy = buildConfig(imageDefaultEnv(kimi));
    const attached = buildConfig(imageDefaultEnv({ ...kimi, NEMOCLAW_OPENSHELL_LINE: "0.1" }));

    expect(legacy.plugins.load).toBeDefined();
    expect(attached.plugins.load).toBeUndefined();
    expect(attached.tools.toolSearch).toBe(false);
    expect(attached.agents.defaults.compaction).toEqual(SAFEGUARD_COMPACTION);
  });

  it("keeps Tool Search off for either disclosure mode on the 0.1.x line", () => {
    for (const mode of ["progressive", "direct"]) {
      const config = buildConfig(
        imageDefaultEnv({ NEMOCLAW_OPENSHELL_LINE: "0.1", NEMOCLAW_TOOL_DISCLOSURE: mode }),
      );
      expect(config.tools.toolSearch).toBe(false);
      expect(config.tools.toolSearch).not.toEqual(STRUCTURED_TOOL_SEARCH);
    }
  });

  it("builds extra agents without a model on the 0.1.x line", () => {
    const config = buildConfig(
      imageDefaultEnv({
        NEMOCLAW_OPENSHELL_LINE: "0.1",
        NEMOCLAW_EXTRA_AGENTS_JSON_B64: extraAgentsB64({ agents: [extraAgent()] }),
      }),
    );

    expect(config.agents.entries.research).toBeDefined();
    expect(config.agents.entries.research).not.toHaveProperty("model");
    expect(config.models).toBeUndefined();
  });

  it("rejects explicit extra agent and subagent models on the 0.1.x line", () => {
    const payloads = [
      { agents: [extraAgent({ model: "inference/research-model" })] },
      { agents: [extraAgent({ subagents: { model: "inference/worker-model" } })] },
      { agents: [extraAgent()], main: { subagents: { model: "inference/worker-model" } } },
    ];
    for (const payload of payloads) {
      expect(() =>
        buildConfig(
          imageDefaultEnv({
            NEMOCLAW_OPENSHELL_LINE: "0.1",
            NEMOCLAW_EXTRA_AGENTS_JSON_B64: extraAgentsB64(payload),
          }),
        ),
      ).toThrow(/NEMOCLAW_OPENSHELL_LINE=0\.1 images ship no inference provider/);
    }
  });

  it("rejects an unknown OpenShell line", () => {
    expect(() => buildConfig(imageDefaultEnv({ NEMOCLAW_OPENSHELL_LINE: "0.2" }))).toThrow(
      /NEMOCLAW_OPENSHELL_LINE must be empty or one of: 0\.0, 0\.1/,
    );
  });
});
