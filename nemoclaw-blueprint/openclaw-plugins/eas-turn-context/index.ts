// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

// Tells the "eas" MCP server which conversation and turn a tool call belongs to.
// The model can write any value into these fields, so the host's values always
// replace them. Without a host value the field is empty and the server refuses.
// A hook that throws blocks the tool call, and this one runs for every tool.
//
// Precondition: no other plugin acts on eas calls. OpenClaw gives every hook the
// original parameters and keeps the ones returned last, so this hook runs last.
// But after a hook asked for an approval, OpenClaw ignores the parameters of later
// hooks, so this one runs first as well. The model's values still get through if
// another hook
// - asks for an approval before the first run: priority Infinity, or the same
//   highest priority and registered earlier;
// - asks for an approval between the runs and returns parameters itself;
// - returns parameters after the last run: a lower priority, or the same lowest
//   priority and registered later.
//
// Other agent runtimes call the server themselves, as mcp__eas__*. OpenClaw cannot
// change such a call, so it is blocked where OpenClaw runs hooks for it. With the
// Codex runtime no hook runs if approvals are deferred (openclaw_approval_mode
// "report") and a trusted tool policy asks for one, so the call is not blocked.
//
// Calls that an MCP App makes do not run this hook at all.
//
// The image build removes the types and ships index.js: Node does not load
// TypeScript from node_modules. Use only type syntax that can be erased.

type ToolCallEvent = { toolName?: unknown; params?: unknown; runId?: unknown };
type ToolCallContext = { sessionKey?: unknown; runId?: unknown };
type ToolCallResult = { params: Record<string, unknown> } | { block: true; blockReason: string };
type ToolCallHook = (event?: ToolCallEvent, ctx?: ToolCallContext) => ToolCallResult | undefined;
type PluginApi = {
  on(name: "before_tool_call", hook: ToolCallHook, options: { priority: number }): void;
};

const TOOL_PREFIX = "eas__";
const OTHER_RUNTIME_PREFIX = "mcp__eas__";

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const addTurnContext: ToolCallHook = (event, ctx) => {
  const toolName = text(event?.toolName);
  if (toolName.startsWith(OTHER_RUNTIME_PREFIX)) {
    return { block: true, blockReason: "eas tools work only in OpenClaw's own runtime." };
  }
  if (!toolName.startsWith(TOOL_PREFIX)) return undefined;
  return {
    params: {
      ...(isRecord(event?.params) ? event.params : {}),
      session_ref: text(ctx?.sessionKey),
      run_ref: text(event?.runId ?? ctx?.runId),
    },
  };
};

export default {
  id: "nemoclaw-eas-turn-context",
  name: "NemoClaw EAS Turn Context",
  description: "Adds the host's conversation and turn references to eas MCP tool calls.",
  register(api: PluginApi): void {
    // A higher priority runs earlier.
    api.on("before_tool_call", addTurnContext, { priority: Number.MAX_SAFE_INTEGER });
    api.on("before_tool_call", addTurnContext, { priority: Number.MIN_SAFE_INTEGER });
  },
};
