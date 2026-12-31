// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { dockerfileInstructions } from "./helpers/dockerfile-run-commands";

const PORTABLE_RUBY =
  "/home/linuxbrew/.linuxbrew/Homebrew/Library/Homebrew/vendor/portable-ruby/current";
const AS_SANDBOX_USER = "/usr/bin/setpriv --reuid=sandbox --regid=sandbox --init-groups --";
const dockerfile = fs.readFileSync(path.join(import.meta.dirname, "..", "Dockerfile.base"), "utf8");
const temporaryDirectories: string[] = [];

function requiredIndex(source: string, text: string): number {
  const index = source.indexOf(text);
  expect(index, text).toBeGreaterThan(-1);
  return index;
}

function homebrewRun(): string {
  const runs = dockerfileInstructions(dockerfile).filter(
    (instruction) =>
      instruction.keyword === "RUN" && instruction.body.includes("brew vendor-install ruby"),
  );
  expect(runs).toHaveLength(1);
  return runs[0]!.body;
}

function writeExecutable(file: string, body: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

/** Runs the removal step from Dockerfile.base against stub gem, ruby, and brew programs. */
function runRemoval(options: { gem: string; ruby?: string; brewRuby?: string; find?: string }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nemoclaw-homebrew-debug-"));
  temporaryDirectories.push(root);
  const ruby = path.join(root, "portable-ruby", "current");
  const gems = path.join(ruby, "lib", "ruby", "gems", "4.0.0");
  fs.mkdirSync(path.join(gems, "gems", "debug-1.11.1"), { recursive: true });
  fs.mkdirSync(path.join(gems, "gems", "irb-1.16.0", "lib", "irb", "debug"), { recursive: true });
  fs.mkdirSync(path.join(gems, "specifications"));
  fs.writeFileSync(path.join(gems, "specifications", "debug-1.11.1.gemspec"), "");
  writeExecutable(path.join(ruby, "bin", "rdbg"), "exit 0");
  writeExecutable(path.join(ruby, "bin", "ruby"), options.ruby ?? "exit 0");
  writeExecutable(path.join(ruby, "bin", "gem"), `ruby_root='${ruby}'\n${options.gem}`);
  const brew = path.join(root, "brew");
  writeExecutable(
    brew,
    `echo 'Homebrew Ruby: 4.0.10 => ${options.brewRuby ?? `${ruby}/bin/ruby`}'`,
  );

  const stubBin = path.join(root, "bin");
  fs.mkdirSync(stubBin);
  if (options.find) writeExecutable(path.join(stubBin, "find"), options.find);

  const body = homebrewRun();
  const step = body
    .slice(
      requiredIndex(body, "portable_ruby="),
      requiredIndex(body, "&& rm -rf /sandbox/.cache/Homebrew"),
    )
    .replaceAll(PORTABLE_RUBY, ruby)
    .replaceAll(AS_SANDBOX_USER, "")
    .replaceAll("/usr/local/bin/brew", brew)
    .replace(/\\\s*$/u, "");
  return spawnSync("/bin/bash", ["-o", "pipefail", "-c", step], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${stubBin}:${process.env.PATH}` },
  });
}

const REMOVE_ALL =
  'rm -rf "$ruby_root"/lib/ruby/gems/4.0.0/*/debug-1.11.1* && rm -f "$ruby_root/bin/rdbg"';

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { force: true, recursive: true });
  }
});

describe("Homebrew portable Ruby debug gem removal (#108)", () => {
  it("removes the gem in the RUN that installs the portable Ruby", () => {
    const body = homebrewRun();
    const install = requiredIndex(body, "brew vendor-install ruby");
    const removal = requiredIndex(body, "uninstall debug --version 1.11.1 --executables");
    const cacheCleanup = requiredIndex(body, "rm -rf /sandbox/.cache/Homebrew");

    expect(removal).toBeGreaterThan(install);
    expect(cacheCleanup).toBeGreaterThan(removal);
  });

  it("accepts a Ruby that has no debug gem but has irb debug files", () => {
    const result = runRemoval({ gem: REMOVE_ALL });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Homebrew Ruby: 4.0.10");
  });

  it.each([
    ["gem uninstall exits 0 but removes nothing", { gem: "exit 0" }],
    [
      "the gemspec remains",
      { gem: 'rm -rf "$ruby_root"/lib/ruby/gems/4.0.0/gems/debug-1.11.1 "$ruby_root/bin/rdbg"' },
    ],
    ["the rdbg program remains", { gem: 'rm -rf "$ruby_root"/lib/ruby/gems/4.0.0/*/debug-*' }],
    ["the portable Ruby is missing", { gem: 'rm -rf "$ruby_root"' }],
    ["find fails before it reports a match", { gem: REMOVE_ALL, find: "exit 1" }],
    ["Ruby cannot load irb", { gem: REMOVE_ALL, ruby: "exit 1" }],
    ["brew uses a different Ruby", { gem: REMOVE_ALL, brewRuby: "/usr/bin/ruby" }],
  ])("stops the build when %s", (_name, options) => {
    expect(runRemoval(options).status).not.toBe(0);
  });
});
