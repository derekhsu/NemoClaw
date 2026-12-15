// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0
//
// /etc/chromium.d/nemoclaw-openshell in the Hermes 0.1.x tools image
// (agents/hermes-01x/chromium-openshell.sh, #82).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const AGENT = path.resolve(import.meta.dirname, "../agents/hermes-01x");

// ── chromium-openshell.sh (#82) ─────────────────────────────────────────
// Chromium keeps its crash database under $HOME/.config/chromium even with
// --user-data-dir. The API profile's HOME is read-only, so Chromium exited
// when a sandbox administrator enabled the browser tools for the API profile.
// The flags file points CHROME_CONFIG_HOME at a new mode-0700 directory instead.
// The harness sources the file the way the Debian /usr/bin/chromium wrapper
// does, but under `set -eu`.
describe.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "chromium-openshell.sh (#82)",
  () => {
    const SNIPPET = path.join(AGENT, "chromium-openshell.sh");
    const FLAGS_LINE =
      'export CHROMIUM_FLAGS="$CHROMIUM_FLAGS --no-sandbox --no-zygote --disable-gpu"';
    let dir: string;
    let flagsDir: string;
    const outsideTmp: string[] = [];
    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), "chromium-openshell-"));
      flagsDir = path.join(dir, "chromium.d");
      fs.mkdirSync(flagsDir);
      fs.copyFileSync(SNIPPET, path.join(flagsDir, "nemoclaw-openshell"));
    });
    afterEach(() => {
      for (const created of outsideTmp.splice(0))
        fs.rmSync(created, { recursive: true, force: true });
      for (const entry of fs.readdirSync(dir, { recursive: true }) as string[]) {
        fs.chmodSync(path.join(dir, entry), 0o700);
      }
      fs.rmSync(dir, { recursive: true, force: true });
    });

    function mkdir(name: string, mode = 0o700): string {
      const target = path.join(dir, name);
      fs.mkdirSync(target, { recursive: true });
      fs.chmodSync(target, mode);
      return target;
    }

    function source(env: Record<string, string>) {
      const script = [
        'CHROMIUM_FLAGS=""',
        'for file in "$1"/*; do . $file; done',
        'printf "file=%s\\n" "$file"',
        'printf "flags=%s\\n" "$CHROMIUM_FLAGS"',
        'printf "chrome_config_home=%s\\n" "${CHROME_CONFIG_HOME:-}"',
        'printf "xdg_config_home=%s\\n" "${XDG_CONFIG_HOME:-}"',
        "set",
      ].join("\n");
      const result = spawnSync("sh", ["-eu", "-c", script, "sh", flagsDir], {
        encoding: "utf8",
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin", ...env },
      });
      expect(result.status, result.stderr).toBe(0);
      const value = (key: string) =>
        result.stdout.match(new RegExp(`^${key}=(.*)$`, "m"))?.[1] ?? "";
      const configHome = value("chrome_config_home");
      return {
        file: value("file"),
        flags: value("flags"),
        configHome,
        xdg: value("xdg_config_home"),
        leaked: result.stdout.split("\n").filter((line) => line.startsWith("_nemoclaw_")),
      };
    }

    function expectPrivateDir(target: string, parent: string) {
      expect(path.dirname(target)).toBe(parent);
      expect(path.basename(target)).toMatch(/^chromium-config\.[A-Za-z0-9]{6}$/);
      const stat = fs.lstatSync(target);
      expect(stat.isDirectory()).toBe(true);
      expect(stat.mode & 0o777).toBe(0o700);
      expect(fs.readdirSync(target)).toEqual([]);
    }

    it("keeps the OpenShell flags line and the wrapper's loop variable", () => {
      expect(fs.readFileSync(SNIPPET, "utf8").split("\n")).toContain(FLAGS_LINE);
      const home = mkdir("home");
      const out = source({ HOME: home });
      expect(out.flags).toBe(" --no-sandbox --no-zygote --disable-gpu");
      expect(out.file).toBe(path.join(flagsDir, "nemoclaw-openshell"));
      expect(out.leaked).toEqual([]);
    });

    it("sets no config directory when Chromium can create a directory in HOME or its .config", () => {
      const home = mkdir("home");
      expect(source({ HOME: home, TMPDIR: mkdir("tmp") }).configHome).toBe("");
      expect(fs.readdirSync(home)).toEqual([]);

      mkdir("home/.config");
      expect(source({ HOME: home }).configHome).toBe("");
      expect(fs.readdirSync(path.join(home, ".config"))).toEqual([]);
    });

    it("uses a new mode-0700 directory under TMPDIR when HOME is read-only", () => {
      const tmp = mkdir("tmp");
      const home = mkdir("home", 0o500);
      const first = source({ HOME: home, TMPDIR: tmp });
      expectPrivateDir(first.configHome, tmp);
      expect(first.leaked).toEqual([]);
      expect(fs.readdirSync(home)).toEqual([]);

      const second = source({ HOME: home, TMPDIR: tmp });
      expectPrivateDir(second.configHome, tmp);
      expect(second.configHome).not.toBe(first.configHome);
    });

    it("treats a read-only .config in a writable HOME as read-only", () => {
      const tmp = mkdir("tmp");
      const home = mkdir("home");
      mkdir("home/.config", 0o500);
      expectPrivateDir(source({ HOME: home, TMPDIR: tmp }).configHome, tmp);
    });

    it("falls back to HOME/tmp, then HOME/.cache, then /tmp", () => {
      const home = mkdir("home");
      const homeTmp = mkdir("home/tmp");
      const homeCache = mkdir("home/.cache");
      fs.chmodSync(home, 0o500);
      const readOnlyTmp = mkdir("readonly-tmp", 0o500);
      expectPrivateDir(source({ HOME: home }).configHome, homeTmp);
      expectPrivateDir(
        source({ HOME: home, TMPDIR: path.join(dir, "missing") }).configHome,
        homeTmp,
      );

      fs.chmodSync(homeTmp, 0o500);
      expectPrivateDir(source({ HOME: home, TMPDIR: readOnlyTmp }).configHome, homeCache);

      fs.chmodSync(homeCache, 0o500);
      const last = source({ HOME: home, TMPDIR: readOnlyTmp });
      // The last fallback creates a directory in the host's /tmp; afterEach removes it.
      outsideTmp.push(last.configHome);
      expect(path.dirname(last.configHome)).toBe("/tmp");
      expect(fs.lstatSync(last.configHome).isDirectory()).toBe(true);
      expect(fs.lstatSync(last.configHome).mode & 0o777).toBe(0o700);
    });

    it("keeps CHROME_CONFIG_HOME or XDG_CONFIG_HOME that the caller set", () => {
      const tmp = mkdir("tmp");
      const home = mkdir("home", 0o500);
      expect(source({ HOME: home, TMPDIR: tmp, CHROME_CONFIG_HOME: "/caller" }).configHome).toBe(
        "/caller",
      );
      const xdg = source({ HOME: home, TMPDIR: tmp, XDG_CONFIG_HOME: "/caller-xdg" });
      expect(xdg.configHome).toBe("");
      expect(xdg.xdg).toBe("/caller-xdg");
      expect(fs.readdirSync(tmp)).toEqual([]);
    });

    it("ignores a symbolic link planted at a fixed name in TMPDIR", () => {
      const tmp = mkdir("tmp");
      const home = mkdir("home", 0o500);
      const target = mkdir("victim");
      fs.symlinkSync(target, path.join(tmp, "chromium-config"));
      const out = source({ HOME: home, TMPDIR: tmp });
      expectPrivateDir(out.configHome, tmp);
      expect(fs.readdirSync(target)).toEqual([]);
    });

    // source-shape-contract: security -- The flags file runs in every Chromium start, so only the tools image may install it, and only root-owned with mode 0644
    it("is installed root-owned with mode 0644 only in the tools image", () => {
      const tools = fs.readFileSync(path.join(AGENT, "Dockerfile.tools"), "utf8");
      expect(tools).toContain("agents/hermes-01x/chromium-openshell.sh");
      expect(tools).toContain(
        "install -o root -g root -m 0644 /tmp/nemoclaw-tools/chromium-openshell.sh \\\n        /etc/chromium.d/nemoclaw-openshell;",
      );
      expect(tools).toContain(
        'test "$(stat -c \'%U:%G %a\' /etc/chromium.d/nemoclaw-openshell)" = "root:root 644";',
      );
      const standard = fs.readFileSync(path.join(AGENT, "Dockerfile"), "utf8");
      expect(standard).not.toContain("chromium-openshell");
      expect(standard).not.toContain("/etc/chromium.d");
    });
  },
);
