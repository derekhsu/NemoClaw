// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

const PLUGIN_DIR = path.resolve(
  import.meta.dirname,
  "..",
  "nemoclaw-blueprint",
  "openclaw-plugins",
  "eas-turn-context",
);

const plugin = require(path.join(PLUGIN_DIR, "index.js"));

type Handler = (event: unknown, ctx?: unknown) => { params: Record<string, unknown> } | undefined;

function registeredHooks(): Array<[string, Handler]> {
  const hooks: Array<[string, Handler]> = [];
  // Only `on` exists: a plugin that used another host API would throw here.
  plugin.register({ on: (name: string, handler: Handler) => hooks.push([name, handler]) });
  return hooks;
}

const beforeToolCall = registeredHooks()[0][1];
const CTX = { sessionKey: "agent:main:session-abc", runId: "chatcmpl_ctx" };

function readJson(name: string) {
  return JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, name), "utf-8"));
}

describe("eas turn context plugin", () => {
  it("registers one before_tool_call hook and nothing else", () => {
    expect(registeredHooks().map(([name]) => name)).toEqual(["before_tool_call"]);
  });

  it("adds the conversation and turn to an eas tool call", () => {
    const event = { toolName: "eas__open_page", params: { page: "a" }, runId: "chatcmpl_event" };
    expect(beforeToolCall(event, CTX)).toEqual({
      params: { page: "a", session_ref: "agent:main:session-abc", run_ref: "chatcmpl_event" },
    });
    expect(event.params).toEqual({ page: "a" });
  });

  it("replaces references that the model supplied", () => {
    const params = { session_ref: "session-someone-else", run_ref: "forged", page: "a" };
    expect(beforeToolCall({ toolName: "eas__open_page", params }, CTX)).toEqual({
      params: { page: "a", session_ref: "agent:main:session-abc", run_ref: "chatcmpl_ctx" },
    });
  });

  it.each([
    ["no context", undefined],
    ["an empty context", {}],
    ["values that are not strings", { sessionKey: { toString: () => "x" }, runId: 7 }],
  ])("sends empty references when the host gives %s", (_label, ctx) => {
    const params = { session_ref: "forged", run_ref: "forged" };
    expect(beforeToolCall({ toolName: "eas__open_page", params }, ctx)).toEqual({
      params: { session_ref: "", run_ref: "" },
    });
  });

  it.each([
    undefined,
    null,
    "text",
    ["a"],
  ])("accepts params that are not an object: %j", (params) => {
    expect(beforeToolCall({ toolName: "eas__status", params }, CTX)).toEqual({
      params: { session_ref: "agent:main:session-abc", run_ref: "chatcmpl_ctx" },
    });
  });

  it.each([
    "exec",
    "tool_call",
    "eas",
    "eas_open",
    "measeas__open",
    "other__eas__open",
    "",
    undefined,
  ])("leaves another tool alone: %j", (toolName) => {
    expect(beforeToolCall({ toolName, params: { session_ref: "kept" } }, CTX)).toBeUndefined();
  });

  it("does not throw on a missing event, because a throw would block every tool", () => {
    expect(beforeToolCall(undefined, undefined)).toBeUndefined();
  });

  it("declares startup loading, stays disabled by default and accepts no config", () => {
    const manifest = readJson("openclaw.plugin.json");
    expect(manifest.id).toBe(plugin.id);
    expect(manifest.activation).toEqual({ onStartup: true });
    expect(manifest).not.toHaveProperty("enabledByDefault");
    expect(manifest.configSchema).toEqual({
      type: "object",
      properties: {},
      additionalProperties: false,
    });
    expect(readJson("package.json").openclaw).toEqual({ extensions: ["./index.js"] });
  });

  it("works without modules, network or process access", () => {
    // Only `module` exists here, so any use of require, fetch, process or console throws.
    const sandbox = { module: { exports: {} as typeof plugin } };
    vm.runInNewContext(fs.readFileSync(path.join(PLUGIN_DIR, "index.js"), "utf-8"), sandbox);
    const handlers: Handler[] = [];
    sandbox.module.exports.register({ on: (_name: string, run: Handler) => handlers.push(run) });
    const result = handlers[0]({ toolName: "eas__open_page", params: { page: "a" } }, CTX);
    expect(result?.params.session_ref).toBe("agent:main:session-abc");
  });
});
