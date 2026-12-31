// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import { execFileSync } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  hashPackageTree,
  patchOpenClawBundledWebSocket,
} from "../../../scripts/lib/openclaw-npm-remediation.mts";

type PluginName = "discord" | "slack" | "whatsapp";

const temporaryDirectories: string[] = [];
const archiveFor = (version: string) =>
  path.resolve(import.meta.dirname, `../../fixtures/npm/ws-${version}/ws-${version}.tgz`);

function fixture(name: PluginName, version = "2026.9.2") {
  // The remediation resolves real paths; macOS tmpdir() is a symlink.
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "nemoclaw-bundled-ws-")));
  temporaryDirectories.push(root);
  const plugin = path.join(root, "plugin");
  const owner = name === "whatsapp" ? path.join(plugin, "node_modules/baileys") : plugin;
  const ws = path.join(owner, "node_modules/ws");
  mkdirSync(ws, { recursive: true });
  writeFileSync(
    path.join(owner, "package.json"),
    JSON.stringify({ name: "baileys", version: "7.0.0-rc14", dependencies: { ws: "^8.13.0" } }),
  );
  writeFileSync(
    path.join(plugin, "package.json"),
    JSON.stringify({
      name: `@openclaw/${name}`,
      version,
      dependencies: name === "whatsapp" ? { baileys: "7.0.0-rc14" } : { ws: "8.21.3" },
    }),
  );
  execFileSync("tar", ["-xzf", archiveFor("8.21.3"), "--strip-components=1", "-C", ws]);
  const archives = path.join(root, "archives");
  mkdirSync(archives);
  copyFileSync(archiveFor("8.23.4"), path.join(archives, "ws-8.23.4.tgz"));
  return {
    root,
    plugin,
    owner,
    ws,
    archives,
    consumerRequire: createRequire(path.join(owner, "package.json")),
    patch: () =>
      patchOpenClawBundledWebSocket(plugin, root, {
        PATH: process.env.PATH,
        NEMOCLAW_REVIEWED_NPM_ARCHIVE_DIR: archives,
      }),
  };
}

const readJson = (file: string) => JSON.parse(readFileSync(file, "utf8"));

afterEach(() => {
  for (const root of temporaryDirectories.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("OpenClaw bundled WebSocket repair", () => {
  it.each([
    ["discord", { ws: "8.23.4" }],
    ["slack", { ws: "8.23.4" }],
    ["whatsapp", { baileys: "7.0.0-rc14" }],
  ] as const)("replaces the %s bundled ws and accepts a repeated run (#122)", (name, declared) => {
    const f = fixture(name);
    f.patch();
    expect(f.consumerRequire.resolve("ws/package.json")).toBe(path.join(f.ws, "package.json"));
    expect(f.consumerRequire("ws/package.json").version).toBe("8.23.4");
    expect(readJson(path.join(f.plugin, "package.json")).dependencies).toEqual(declared);
    const repaired = hashPackageTree(f.plugin);
    f.patch();
    expect(hashPackageTree(f.plugin)).toBe(repaired);
  });

  it("exchanges compressed messages through the replacement ws (#122)", async () => {
    const f = fixture("slack");
    f.patch();
    const { WebSocket, WebSocketServer } = f.consumerRequire("ws");
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0, perMessageDeflate: true });
    try {
      await once(server, "listening");
      server.on("connection", (socket: InstanceType<typeof WebSocket>) =>
        socket.on("message", (data: Buffer) => socket.send(data.toString())),
      );
      const client = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`);
      await once(client, "open");
      expect(client.extensions).toContain("permessage-deflate");
      const payload = "nemoclaw ".repeat(1_000);
      const reply = once(client, "message");
      client.send(payload);
      expect(String((await reply)[0])).toBe(payload);
      const closed = once(client, "close");
      client.close(1000);
      expect((await closed)[0]).toBe(1000);
    } finally {
      server.close();
    }
  });

  it.each([
    "source",
    "archive",
  ] as const)("keeps the bundled package when the %s bytes fail verification (#122)", (corruption) => {
    const f = fixture("whatsapp");
    writeFileSync(
      corruption === "source"
        ? path.join(f.ws, "index.js")
        : path.join(f.archives, "ws-8.23.4.tgz"),
      "unreviewed bytes",
    );
    const before = hashPackageTree(f.plugin);
    expect(f.patch).toThrow("integrity mismatch");
    expect(hashPackageTree(f.plugin)).toBe(before);
  });

  it.each([
    ["plugin version", "discord", "plugin", { version: "2026.9.3" }, "plugin identity changed"],
    ["exact pin", "slack", "plugin", { dependencies: { ws: "^8.0.0" } }, "dependency changed"],
    ["Baileys version", "whatsapp", "owner", { version: "0.0.0" }, "must be baileys@7.0.0-rc14"],
    ["Baileys range", "whatsapp", "owner", { dependencies: { ws: "*" } }, "dependency changed"],
  ] as const)("rejects a changed %s before it changes the package (#122)", (_label, name, manifestOwner, change, message) => {
    const f = fixture(name);
    const manifest = path.join(f[manifestOwner], "package.json");
    writeFileSync(manifest, JSON.stringify({ ...readJson(manifest), ...change }));
    const before = hashPackageTree(f.plugin);
    expect(f.patch).toThrow(message);
    expect(hashPackageTree(f.plugin)).toBe(before);
  });

  it("rejects a linked dependency directory before it changes the target (#122)", () => {
    const f = fixture("discord");
    const outside = path.join(f.root, "outside");
    renameSync(path.join(f.plugin, "node_modules"), outside);
    symlinkSync(outside, path.join(f.plugin, "node_modules"));
    const before = hashPackageTree(outside);
    expect(f.patch).toThrow("real package directories");
    expect(hashPackageTree(outside)).toBe(before);
  });

  it("rejects hard-linked plugin metadata before it changes the package (#122)", () => {
    const f = fixture("slack");
    linkSync(path.join(f.plugin, "package.json"), path.join(f.root, "linked.json"));
    const before = hashPackageTree(f.plugin);
    expect(f.patch).toThrow("single regular plugin metadata");
    expect(hashPackageTree(f.plugin)).toBe(before);
  });
});
