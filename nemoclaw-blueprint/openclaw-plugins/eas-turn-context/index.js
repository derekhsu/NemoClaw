// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

// Tells the "eas" MCP server which conversation and turn a tool call belongs to.
// The model can write any value into these fields, so the host's values always
// replace them. Without a host value the field is empty and the server refuses.
// A hook that throws blocks the tool call, and this one runs for every tool.

const TOOL_PREFIX = "eas__";

function text(value) {
  return typeof value === "string" ? value : "";
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

module.exports = {
  id: "nemoclaw-eas-turn-context",
  name: "NemoClaw EAS Turn Context",
  description: "Adds the host's conversation and turn references to eas MCP tool calls.",
  register(api) {
    api.on("before_tool_call", (event, ctx) => {
      if (!text(event?.toolName).startsWith(TOOL_PREFIX)) return undefined;
      return {
        params: {
          ...(isRecord(event.params) ? event.params : {}),
          session_ref: text(ctx?.sessionKey),
          run_ref: text(event.runId ?? ctx?.runId),
        },
      };
    });
  },
};
