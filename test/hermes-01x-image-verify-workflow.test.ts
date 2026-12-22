// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0
//
// The Hermes OpenShell 0.1.x verify workflow builds agents/hermes-01x without
// publishing it (#98). hermes-01x-image.yaml publishes the same Dockerfiles.

import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import picomatch from "picomatch";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import YAML from "yaml";

type Step = {
  env?: Record<string, string>;
  id?: string;
  name?: string;
  run?: string;
  uses?: string;
  with?: Record<string, unknown>;
};

type Job = {
  if?: string;
  permissions?: unknown;
  "runs-on"?: string;
  steps?: Step[];
  strategy?: { "fail-fast"?: boolean; matrix?: { include?: Record<string, string>[] } };
};

type Workflow = {
  jobs?: Record<string, Job>;
  on?: Record<string, { branches?: string[]; paths?: string[] } | null>;
  permissions?: unknown;
};

const repoRoot = path.resolve(import.meta.dirname, "..");
const workflowPath = path.join(repoRoot, ".github", "workflows", "hermes-01x-image-verify.yaml");
const workflow = YAML.parse(fs.readFileSync(workflowPath, "utf8")) as Workflow;
const verify = workflow.jobs?.verify ?? {};
const steps = verify.steps ?? [];

function step(name: string): Step {
  const found = steps.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`hermes-01x-image-verify.yaml is missing '${name}'`);
  return found;
}

const guard = step("Guard production build args");
const baseBuild = step("Build base image without publishing");
const resolveBase = step("Resolve base image");
const finalBuild = step("Build final image without publishing");
const layerCount = step("Check final image layer count");

describe("Hermes OpenShell 0.1.x verify workflow (#98)", () => {
  it("runs on Hermes OpenShell 0.1.x pull requests and on demand, but not for Dockerfile.tools", () => {
    expect(Object.keys(workflow.on ?? {})).toEqual(["pull_request", "workflow_dispatch"]);
    expect(workflow.on?.pull_request?.branches).toEqual(["feat/image-only-cli"]);
    expect(workflow.on?.pull_request?.paths).toEqual([
      "agents/hermes-01x/**",
      "!agents/hermes-01x/Dockerfile.tools",
      "src/lib/sandbox-base-image/**",
      "scripts/security/**",
      "scripts/checks/resolve-hermes-pr-source-base.sh",
      "scripts/check-production-build-args.sh",
      "scripts/check-image-layer-count.sh",
      "ci/reviewed-npm-audit.json",
      "nemoclaw-blueprint/**",
      "scripts/gateway-control.sh",
      "scripts/lib/**",
      "scripts/managed-bootstrap-*",
      "scripts/managed-gateway-control.py",
      "scripts/managed-startup-hold.sh",
      "scripts/state-dir-guard.py",
      "scripts/patch-bundled-npm-*.mts",
      "scripts/upgrade-bundled-npm.mts",
      "src/lib/actions/sandbox/openshell-child-visible-credentials.v0.1.7.json",
      "src/lib/core/endpoint-url-safety.ts",
      "src/lib/hermes-managed-route.ts",
      "src/lib/inference-credential.ts",
      "src/lib/inference/**",
      "src/lib/messaging/**",
      "src/lib/tool-disclosure.ts",
      "tools/mcp-tool-discovery-runtime/reviewed-runtime-bundle/**",
      "vendor/clawshell/sandbox-mcp-server/**",
      ".github/workflows/hermes-01x-image-verify.yaml",
    ]);
    expect(verify.if).toBe("github.repository == 'derekhsu/NemoClaw'");
  });

  // source-shape-contract: compatibility -- A shared file that the 0.1.x Dockerfiles copy must start the verify workflow, so the paths filter is checked against the Dockerfile COPY sources.
  it("starts for every shared file that the verified Dockerfiles copy into the image", () => {
    const patterns = workflow.on?.pull_request?.paths ?? [];
    const matchers = patterns
      .filter((pattern) => !pattern.startsWith("!"))
      .map((pattern) => picomatch(pattern, { dot: true }));
    const missing: string[] = [];
    for (const dockerfile of ["Dockerfile", "Dockerfile.base"]) {
      const text = fs
        .readFileSync(path.join(repoRoot, "agents/hermes-01x", dockerfile), "utf8")
        .replace(/\\\r?\n/gu, " ");
      const sources = new Set<string>();
      for (const match of text.matchAll(/^(?:COPY|ADD)\s+(.*)$/gmu)) {
        const parts = (match[1] ?? "").split(/\s+/u).filter((part) => !part.startsWith("--"));
        for (const source of parts.slice(0, -1)) sources.add(source);
      }
      for (const match of text.matchAll(/source=([^,\s]+)/gu)) sources.add(match[1] ?? "");
      for (const source of sources) {
        if (!source || source.includes("$") || source.startsWith("/") || /^https?:/u.test(source)) {
          continue;
        }
        const candidate = source.endsWith("/") ? `${source}x` : source;
        if (!matchers.some((matches) => matches(candidate)))
          missing.push(`${dockerfile}: ${source}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("cannot publish: read-only token, no registry login, no secrets, no push", () => {
    const text = JSON.stringify(workflow);
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(verify.permissions).toBeUndefined();
    expect(text).not.toContain("docker/login-action");
    expect(text).not.toContain("secrets.");
    expect(text).not.toMatch(/push=true|push-by-digest/u);
    expect(text).not.toMatch(/ghcr\.io|nvidia|docker\.io/iu);
    for (const build of [baseBuild, finalBuild]) {
      expect(build.with?.push).toBe(false);
      expect(build.with?.provenance).toBe(false);
      expect(build.with?.sbom).toBe(false);
      expect(String(build.with?.outputs)).toMatch(/^type=oci,dest=\$\{\{ runner\.temp \}\}\//u);
    }
  });

  it("builds the base and the final image on native amd64 and arm64 runners", () => {
    expect(verify["runs-on"]).toBe("${{ matrix.runner }}");
    expect(verify.strategy?.["fail-fast"]).toBe(false);
    expect(verify.strategy?.matrix?.include).toEqual([
      { arch: "amd64", runner: "ubuntu-24.04" },
      { arch: "arm64", runner: "ubuntu-24.04-arm" },
    ]);
    expect(baseBuild.with?.file).toBe("agents/hermes-01x/Dockerfile.base");
    expect(finalBuild.with?.file).toBe("agents/hermes-01x/Dockerfile");
    for (const build of [baseBuild, finalBuild]) {
      expect(build.with?.platforms).toBe("linux/${{ matrix.arch }}");
    }
  });

  it("feeds the checked base layout to the final build instead of a registry image", () => {
    expect(steps.indexOf(guard)).toBeLessThan(steps.indexOf(baseBuild));
    expect(steps.indexOf(baseBuild)).toBeLessThan(steps.indexOf(resolveBase));
    expect(steps.indexOf(resolveBase)).toBeLessThan(steps.indexOf(finalBuild));
    expect(steps.indexOf(finalBuild)).toBeLessThan(steps.indexOf(layerCount));

    expect(baseBuild.id).toBe("base_build");
    expect(resolveBase.id).toBe("base");
    expect(resolveBase.env).toEqual({
      DIGEST: "${{ steps.base_build.outputs.digest }}",
      PLATFORM: "linux/${{ matrix.arch }}",
    });
    expect(resolveBase.run).toContain(
      'bash scripts/checks/resolve-hermes-pr-source-base.sh "$RUNNER_TEMP/hermes-01x-base" "$DIGEST" "$PLATFORM"',
    );
    expect(String(baseBuild.with?.outputs)).toContain("/hermes-01x-base,");
    expect(finalBuild.with?.["build-contexts"]).toBe("${{ steps.base.outputs.context }}");
    expect(String(finalBuild.with?.["build-args"]).trim()).toBe(
      "BASE_IMAGE=${{ steps.base.outputs.ref }}",
    );

    expect(guard.run).toContain(
      "scripts/check-production-build-args.sh -f agents/hermes-01x/Dockerfile.base",
    );
  });

  it("guards the same base reference that the resolver gives the final build", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-01x-base-layout-"));
    try {
      const sha = (data: string) => crypto.createHash("sha256").update(data).digest("hex");
      const blobs = path.join(tmp, "hermes-01x-base", "blobs", "sha256");
      fs.mkdirSync(blobs, { recursive: true });
      const config = JSON.stringify({ os: "linux", architecture: "arm64" });
      fs.writeFileSync(path.join(blobs, sha(config)), config);
      const manifest = JSON.stringify({ config: { digest: `sha256:${sha(config)}` }, layers: [] });
      fs.writeFileSync(path.join(blobs, sha(manifest)), manifest);
      fs.writeFileSync(
        path.join(tmp, "hermes-01x-base", "index.json"),
        JSON.stringify({
          manifests: [
            {
              mediaType: "application/vnd.oci.image.manifest.v1+json",
              digest: `sha256:${sha(manifest)}`,
            },
          ],
        }),
      );
      const output = path.join(tmp, "github-output");
      const resolved = spawnSync("bash", ["-c", resolveBase.run ?? ""], {
        cwd: repoRoot,
        encoding: "utf8",
        env: {
          ...process.env,
          RUNNER_TEMP: tmp,
          DIGEST: `sha256:${sha(manifest)}`,
          PLATFORM: "linux/arm64",
          GITHUB_OUTPUT: output,
        },
      });
      expect(resolved.status, resolved.stderr).toBe(0);
      const ref = fs.readFileSync(output, "utf8").match(/^ref=(.+)$/mu)?.[1];
      expect(guard.run).toContain(
        `scripts/check-production-build-args.sh -f agents/hermes-01x/Dockerfile --build-arg "BASE_IMAGE=${ref}"`,
      );
      expect(fs.readFileSync(output, "utf8")).toContain(
        `context=${ref}=oci-layout://${tmp}/hermes-01x-base@sha256:${sha(manifest)}`,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("caches only in its own GitHub Actions cache scopes", () => {
    for (const [build, name] of [
      [baseBuild, "base"],
      [finalBuild, "final"],
    ] as const) {
      expect(build.with?.["cache-from"]).toBe(
        `type=gha,scope=hermes-01x-verify-${name}-\${{ matrix.arch }}`,
      );
      expect(build.with?.["cache-to"]).toBe(
        `type=gha,mode=max,scope=hermes-01x-verify-${name}-\${{ matrix.arch }}`,
      );
    }
  });

  it("pins every action to a full commit SHA", () => {
    const uses = steps.map((candidate) => candidate.uses).filter(Boolean);
    expect(uses.length).toBeGreaterThan(0);
    for (const action of uses) expect(action).toMatch(/^[^@]+@[0-9a-f]{40}$/u);
  });

  describe("layer count check", () => {
    const digest = (seed: string) =>
      `sha256:${Buffer.from(seed).toString("hex").padEnd(64, "0").slice(0, 64)}`;
    let tmp: string;

    beforeEach(() => {
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-01x-layers-"));
    });
    afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

    function layout(layers: number, listed = digest("final")): string {
      const root = path.join(tmp, "hermes-01x-final");
      fs.mkdirSync(path.join(root, "blobs", "sha256"), { recursive: true });
      fs.writeFileSync(
        path.join(root, "index.json"),
        JSON.stringify({ manifests: [{ digest: listed }] }),
      );
      fs.writeFileSync(
        path.join(root, "blobs", "sha256", digest("final").slice(7)),
        JSON.stringify({ layers: Array.from({ length: layers }, () => ({})) }),
      );
      return digest("final");
    }

    function run(imageDigest: string) {
      return spawnSync("bash", ["-c", layerCount.run ?? ""], {
        cwd: repoRoot,
        encoding: "utf8",
        env: { ...process.env, RUNNER_TEMP: tmp, DIGEST: imageDigest, ARCH: "amd64" },
      });
    }

    it("accepts a final image at the shared layer limit", () => {
      const result = run(layout(115));
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain("linux/amd64: 115 layers (limit 115)");
    });

    it("rejects a final image above the shared layer limit", () => {
      const result = run(layout(116));
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("final image has 116 layers; the limit is 115");
    });

    it("rejects a layout that does not hold the built digest", () => {
      layout(10, digest("other"));
      const result = run(digest("final"));
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("final image layout does not hold");
    });
  });
});
