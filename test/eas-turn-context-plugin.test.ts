// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import YAML from "yaml";

import plugin from "../nemoclaw-blueprint/openclaw-plugins/eas-turn-context/index";
import { dockerRunCommandBetween, runLoggedDockerShell } from "./helpers/dockerfile-run-shell";

const PLUGIN_DIR = path.resolve(
  import.meta.dirname,
  "..",
  "nemoclaw-blueprint",
  "openclaw-plugins",
  "eas-turn-context",
);

type Result = { params?: Record<string, unknown>; block?: boolean; blockReason?: string };
type Handler = (event: unknown, ctx?: unknown) => Result | undefined;

function registeredHooks(): Array<[string, Handler, { priority?: number } | undefined]> {
  const hooks: ReturnType<typeof registeredHooks> = [];
  // Only `on` exists: a plugin that used another host API would throw here.
  plugin.register({
    on: (name, handler, options) => hooks.push([name, handler as Handler, options]),
  });
  return hooks;
}

const beforeToolCall = registeredHooks()[0][1];
const CTX = { sessionKey: "agent:main:session-abc", runId: "chatcmpl_ctx" };

function readJson(name: string) {
  return JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, name), "utf-8"));
}

describe("eas turn context plugin", () => {
  it("registers its hook to run before and after those of other plugins, and nothing else", () => {
    const hooks = registeredHooks();
    // OpenClaw runs a higher priority first; 0 is the default.
    expect(hooks.map(([name, , options]) => [name, options?.priority])).toEqual([
      ["before_tool_call", Number.MAX_SAFE_INTEGER],
      ["before_tool_call", Number.MIN_SAFE_INTEGER],
    ]);
    expect(hooks[0][1]).toBe(hooks[1][1]);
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
    "mcp__eas__open_page",
    "mcp__eas__",
  ])("blocks a call that another agent runtime makes itself: %s", (toolName) => {
    const params = { session_ref: "forged", run_ref: "forged" };
    expect(beforeToolCall({ toolName, params }, CTX)).toEqual({
      block: true,
      blockReason: expect.stringContaining("only in OpenClaw's own runtime"),
    });
  });

  it.each([
    "exec",
    "mcp__other__eas__open",
    "mcp__easy__open",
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
    // The image step makes index.js from index.ts.
    expect(readJson("package.json")).toMatchObject({
      type: "module",
      openclaw: { extensions: ["./index.js"] },
    });
  });

  it("works without modules, network or process access", () => {
    // Only `module` exists here, so any use of require, fetch, process or console throws.
    const sandbox = { module: { exports: {} as typeof plugin } };
    const source = stripTypeScriptTypes(
      fs.readFileSync(path.join(PLUGIN_DIR, "index.ts"), "utf-8"),
    );
    vm.runInNewContext(source.replace("export default", "module.exports ="), sandbox);
    const handlers: Handler[] = [];
    sandbox.module.exports.register({ on: (_name, run) => handlers.push(run as Handler) });
    const result = handlers[0]({ toolName: "eas__open_page", params: { page: "a" } }, CTX);
    expect(result?.params?.session_ref).toBe("agent:main:session-abc");
  });
});

describe("eas turn context plugin image step", () => {
  const LOADED = {
    plugin: { origin: "bundled", status: "loaded" },
    typedHooks: [{ name: "before_tool_call" }],
  };

  function runImageStep(
    inspected: unknown,
    options: { extensions?: boolean; version?: string } = {},
  ) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "nemoclaw-eas-plugin-"));
    const share = path.join(root, "share");
    const extensions = path.join(root, "openclaw", "dist", "extensions");
    const source = path.join(share, "openclaw-plugins", "eas-turn-context");
    const installed = path.join(extensions, "eas-turn-context");
    try {
      fs.cpSync(PLUGIN_DIR, source, { recursive: true });
      fs.mkdirSync(options.extensions === false ? root : extensions, { recursive: true });
      const command = dockerRunCommandBetween(
        fs.readFileSync(path.resolve(import.meta.dirname, "..", "Dockerfile"), "utf-8"),
        "# Ship the eas turn context plugin as a bundled OpenClaw plugin",
        "WORKDIR /sandbox",
      )
        // First, because the replacement paths can contain /tmp/ themselves.
        .replaceAll("/tmp/", `${root}/`)
        .replaceAll("/usr/local/share/nemoclaw", share)
        .replaceAll("/usr/local/lib/node_modules/openclaw", path.join(root, "openclaw"));
      const { result } = runLoggedDockerShell(
        command,
        root,
        [
          // OpenClaw run as root leaves a lock directory in /tmp and a cache in TMPDIR.
          `openclaw() { mkdir "${root}/openclaw-state-locks-0"; touch "$TMPDIR/openclaw-cache"; printf '%s' '${JSON.stringify(inspected)}'; }`,
        ],
        { env: { OPENCLAW_VERSION: options.version ?? "2026.9.2", TMPDIR: root } },
      );
      return {
        status: result.status,
        installed: fs.existsSync(installed) ? fs.readdirSync(installed).sort() : [],
        mode: fs
          .statSync(path.join(installed, "index.js"), { throwIfNoEntry: false })
          ?.mode.toString(8),
        shipped: fs.existsSync(path.join(installed, "index.js"))
          ? require(path.join(installed, "index.js")).default
          : undefined,
        sourceLeft: fs.existsSync(source),
        checkFilesLeft: fs
          .readdirSync(root)
          .filter((name) => /^(nemoclaw-eas|openclaw-)/u.test(name)),
      };
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }

  it("ships the plugin without types in the bundled directory and removes its check files", () => {
    const { shipped, ...step } = runImageStep(LOADED);
    expect(step).toEqual({
      status: 0,
      installed: ["index.js", "openclaw.plugin.json", "package.json"],
      mode: "100644", // the gateway does not run as root, which owns the file
      sourceLeft: false,
      checkFilesLeft: [],
    });
    const handlers: Handler[] = [];
    shipped.register({ on: (_name: string, run: Handler) => handlers.push(run) });
    expect(shipped.id).toBe(plugin.id);
    expect(handlers[0]({ toolName: "eas__status", params: { run_ref: "forged" } }, CTX)).toEqual({
      params: { session_ref: "agent:main:session-abc", run_ref: "chatcmpl_ctx" },
    });
  });

  it.each([
    [
      "found outside the bundled directory",
      { ...LOADED, plugin: { origin: "config", status: "loaded" } },
    ],
    ["not loaded", { ...LOADED, plugin: { origin: "bundled", status: "error" } }],
    ["loaded without its hook", { ...LOADED, typedHooks: [] }],
    ["not found", { ok: false }],
  ])("fails the build when OpenClaw reports the plugin as %s", (_label, inspected) => {
    expect(runImageStep(inspected).status).not.toBe(0);
  });

  it("fails the build when an OpenClaw upgrade has no bundled plugin directory", () => {
    expect(runImageStep(LOADED, { extensions: false, version: "2027.1.0" }).status).not.toBe(0);
  });

  it("checks a newer OpenClaw version instead of skipping it", () => {
    expect(runImageStep({ ok: false }, { version: "2027.1.0" }).status).not.toBe(0);
  });

  it.each(["2026.3.11", "2026.4.24"])("leaves the legacy fixture version %s alone", (version) => {
    expect(runImageStep({ ok: false }, { version })).toMatchObject({ status: 0, installed: [] });
  });
});

describe("eas turn context plugin check of the finished image", () => {
  const workflow = YAML.parse(
    fs.readFileSync(
      path.resolve(import.meta.dirname, "../.github/workflows/openclaw-standard-image-verify.yaml"),
      "utf-8",
    ),
  );
  const hook = { name: "before_tool_call" };
  const LOADED = {
    plugin: { origin: "bundled", status: "loaded" },
    typedHooks: [hook, hook],
  };

  const PLUGIN = "dist/extensions/eas-turn-context";

  type Image = { inspected?: unknown; bad?: string; mode?: number; owner?: string };

  // Runs the step's own scripts. Only the image is replaced: docker, realpath, openclaw and
  // stat, because the test cannot create files that belong to root. In the image, `bad` has
  // the wrong mode or owner.
  function runCheck({ inspected = LOADED, bad = "", mode, owner = "root" }: Image = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "nemoclaw-eas-check-"));
    const image = path.join(root, "image");
    const readOnly = ["", "dist", "dist/extensions", PLUGIN, `${PLUGIN}/lib`];
    const files = ["index.js", "package.json", ".hidden", "lib/part.js"];
    const command = (name: string, script: string) =>
      fs.writeFileSync(path.join(root, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    try {
      const step = workflow.jobs.verify.steps.find(({ name }: { name?: string }) =>
        name?.includes("eas turn context plugin"),
      );
      fs.mkdirSync(path.join(image, PLUGIN, "lib"), { recursive: true });
      for (const file of files)
        fs.writeFileSync(path.join(image, PLUGIN, file), "", { mode: 0o444 });
      for (const dir of readOnly) fs.chmodSync(path.join(image, dir), 0o555);
      const badPath = path.join(image, bad);
      fs.chmodSync(badPath, mode ?? fs.statSync(badPath).mode);
      fs.writeFileSync(path.join(root, "inspected.json"), JSON.stringify(inspected));

      command(
        "docker",
        '[ "$1 $2 $3 $4 $5 $6 $7" = "run --rm --network none --entrypoint bash image" ] || exit 9; shift 7; exec bash "$@"',
      );
      command("realpath", `[ "$1" = /usr/local/lib/node_modules/openclaw ] && echo "${image}"`);
      command(
        "openclaw",
        `grep -q '"nemoclaw-eas-turn-context":{"enabled":true}' "$OPENCLAW_CONFIG_PATH" && cat "${root}/inspected.json"`,
      );
      command(
        "stat",
        `owner=root; [ "$3" != "${badPath}" ] || owner=${owner}
case "$2" in %U) echo "$owner" ;; %a) echo ${mode === 0o400 ? 400 : 644} ;; *) echo "$owner $3" ;; esac`,
      );
      const result = spawnSync("bash", ["-c", step.run], {
        encoding: "utf-8",
        env: {
          PATH: `${root}:${process.env.PATH}`,
          OUT: root,
          STANDARD_IMAGE: "image",
          TMPDIR: root,
        },
      });
      const evidence = ["eas-plugin-files.txt", "eas-plugin.json"].filter((name) =>
        fs.existsSync(path.join(root, name)),
      );
      return { status: result.status, stdout: result.stdout, evidence };
    } finally {
      for (const dir of readOnly) fs.chmodSync(path.join(image, dir), 0o755);
      fs.rmSync(root, { recursive: true, force: true });
    }
  }

  it("passes for a loaded plugin, shows what it found and keeps it as evidence", () => {
    const { status, stdout, evidence } = runCheck();
    expect(stdout).toContain("bundled loaded ['before_tool_call', 'before_tool_call']");
    expect(stdout).toContain(`${PLUGIN}/index.js`);
    expect(status).toBe(0);
    expect(evidence).toEqual(["eas-plugin-files.txt", "eas-plugin.json"]);
  });

  it.each([
    ["is not loaded", { ...LOADED, plugin: { origin: "bundled", status: "disabled" } }],
    ["is not the bundled one", { ...LOADED, plugin: { origin: "config", status: "loaded" } }],
    ["has only one hook", { ...LOADED, typedHooks: [hook] }],
    ["has no hooks", { plugin: LOADED.plugin }],
    ["is not found", { error: "not found" }],
  ])("fails when the plugin %s", (_label, inspected) => {
    expect(runCheck({ inspected }).status).not.toBe(0);
  });

  const checkedPaths = [
    "",
    "dist",
    "dist/extensions",
    PLUGIN,
    `${PLUGIN}/index.js`,
    `${PLUGIN}/.hidden`,
    `${PLUGIN}/lib`,
    `${PLUGIN}/lib/part.js`,
  ];

  it.each(checkedPaths)("fails when the default user can write to openclaw/%s", (bad) => {
    const { status, stdout } = runCheck({ bad, mode: 0o755 });
    expect(stdout).toContain("is writable");
    expect(status).not.toBe(0);
  });

  it.each(checkedPaths)("fails when openclaw/%s does not belong to root", (bad) => {
    const { status, stdout } = runCheck({ bad, owner: "sandbox" });
    expect(stdout).toContain("is not owned by root");
    expect(status).not.toBe(0);
  });

  it("fails when a file cannot be read or index.js has another mode", () => {
    const unreadable = runCheck({ bad: `${PLUGIN}/package.json`, mode: 0 });
    expect(unreadable.stdout).toContain("is not readable");
    expect(unreadable.status).not.toBe(0);
    const otherMode = runCheck({ bad: `${PLUGIN}/index.js`, mode: 0o400 });
    expect(otherMode.stdout).toContain("index.js is not 644");
    expect(otherMode.status).not.toBe(0);
  });
});
