// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0
//
// The OpenClaw standard image verify workflow scans the image with Trivy for
// pull requests (#19). A pull request that changes only a dependency lockfile
// copied into the image must still start that scan (#36).

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";
import YAML from "yaml";

import { dockerfileInstructions } from "./helpers/dockerfile-run-commands";
import { execTimeout } from "./helpers/timeouts";

type Step = {
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
  with?: Record<string, string>;
  env?: Record<string, string>;
};
type Workflow = {
  on?: Record<
    string,
    {
      branches?: string[];
      paths?: string[];
      inputs?: Record<string, { type?: string; default?: boolean; required?: boolean }>;
    } | null
  >;
  permissions?: Record<string, string>;
  jobs?: Record<
    string,
    { env?: Record<string, string>; permissions?: Record<string, string>; steps?: Step[] }
  >;
};

const repoRoot = path.resolve(import.meta.dirname, "..");
const workflowPath = path.join(
  repoRoot,
  ".github",
  "workflows",
  "openclaw-standard-image-verify.yaml",
);
const workflow = YAML.parse(fs.readFileSync(workflowPath, "utf8")) as Workflow;
const pullRequestPaths = workflow.on?.pull_request?.paths ?? [];

const steps = workflow.jobs?.verify?.steps ?? [];
const stepIndex = (name: string): number => steps.findIndex((step) => step.name === name);
const swapStep = steps[stepIndex("Add 8 GiB swap")];
const buildStep = steps[stepIndex("Build standard image")];
const buildRun = buildStep?.run ?? "";
const loadStep = steps[stepIndex("Load standard image into Docker")];
const loadRun = loadStep?.run ?? "";
const samplerStep = steps[stepIndex("Write the resource sampler")];
const samplerRun = samplerStep?.run ?? "";
const baseBuildStep = steps[stepIndex("Build base image")];
const resolveStep = steps[stepIndex("Resolve base image")];
const checkBaseStep = steps[stepIndex("Check the base image is the one just built")];
const pruneStep = steps[stepIndex("Free build cache before the standard build")];
const recordStep = steps[stepIndex("Record runner state after the standard build")];
const buildxStep = steps[stepIndex("Set up Docker Buildx")];

const imageDependencyFiles = [
  "agents/openclaw/openclaw-runtime/package.json",
  "agents/openclaw/openclaw-runtime/package-lock.json",
  "agents/openclaw/mcporter-runtime/package.json",
  "agents/openclaw/mcporter-runtime/package-lock.json",
  "nemoclaw/package-lock.json",
];

describe("OpenClaw standard image verify workflow paths", () => {
  it.each(imageDependencyFiles)("starts for a pull request that changes %s (#36)", (file) => {
    expect(pullRequestPaths).toContain(file);
  });

  it("names only files that exist in the repository (#36)", () => {
    for (const file of imageDependencyFiles) {
      expect(fs.existsSync(path.join(repoRoot, file)), file).toBe(true);
    }
  });
});

// The standard build stopped after "exporting layers" with no error message (#141).
// The swap and the sampler record evidence and add memory; they must not hide a
// failed build.
describe("OpenClaw standard image verify workflow build step", () => {
  it("adds 8 GiB swap before the standard build and fails when it cannot", () => {
    expect(stepIndex("Add 8 GiB swap")).toBeGreaterThan(stepIndex("Build base image"));
    expect(stepIndex("Add 8 GiB swap")).toBeLessThan(stepIndex("Build standard image"));
    const run = swapStep?.run ?? "";
    expect(run).toContain("set -euo pipefail");
    expect(run).toContain("fallocate -l 8G");
    expect(run).toContain("chmod 600");
    expect(run).toContain("mkswap");
    expect(run).toContain("swapon");
    expect(run).toContain("swapon --show");
    expect(run).toContain("free -m");
    expect(run).toContain("exit 1");
    expect(run).not.toMatch(/(fallocate|chmod|mkswap|swapon "\$swapfile")[^\n]*\|\|/);
    expect(swapStep?.if).toBeUndefined();
  });

  it("uses the docker-container driver with the pinned action", () => {
    expect(buildxStep?.uses).toMatch(/^docker\/setup-buildx-action@[0-9a-f]{40}$/);
    expect(buildxStep?.with?.driver).toBe("docker-container");
  });

  it("builds the base image to an OCI layout on disk without pushing", () => {
    const options = baseBuildStep?.with ?? {};
    expect(options.outputs).toBe("type=oci,dest=${{ runner.temp }}/openclaw-base,tar=false");
    expect(String(options.push)).toBe("false");
    expect(String(options.provenance)).toBe("false");
    expect(String(options.sbom)).toBe("false");
    expect(options.load).toBeUndefined();
    expect(JSON.stringify(options)).not.toContain("cache-");
  });

  it("passes the base to the standard build as the context just built, not a registry image", () => {
    expect(stepIndex("Resolve base image")).toBeGreaterThan(stepIndex("Build base image"));
    expect(stepIndex("Check the base image is the one just built")).toBeGreaterThan(
      stepIndex("Resolve base image"),
    );
    expect(stepIndex("Check the base image is the one just built")).toBeLessThan(
      stepIndex("Build standard image"),
    );
    expect(resolveStep?.run).toContain("scripts/checks/resolve-hermes-pr-source-base.sh");
    expect(resolveStep?.env?.DIGEST).toBe("${{ steps.base_build.outputs.digest }}");
    expect(workflow.jobs?.verify?.env?.BASE_IMAGE).toBe("nemoclaw-hermes-pr-base");
    const check = checkBaseStep?.run ?? "";
    expect(check).toContain('test "$BASE_IMAGE" = "$BASE_REF"');
    expect(check).toContain("oci-layout://${RUNNER_TEMP}/openclaw-base@sha256:");
    expect(check).toContain("exit 1");
    expect(buildStep?.env?.BASE_CONTEXT).toBe("${{ steps.base.outputs.context }}");
    expect(buildRun).toContain('--build-context "$BASE_CONTEXT"');
    expect(buildRun).toContain('--build-arg "BASE_IMAGE=${BASE_IMAGE}"');
    expect(buildRun).not.toContain("ghcr.io");
  });

  it("builds the standard image to a file with the same inputs as before", () => {
    expect(buildStep?.uses).toBeUndefined();
    expect(buildRun).toContain("set -euo pipefail");
    for (const arg of [
      "--file Dockerfile",
      '--platform "linux/${{ matrix.arch }}"',
      "--build-arg NEMOCLAW_OPENSHELL_LINE=0.1",
      "--provenance=false",
      "--sbom=false",
      '--tag "$STANDARD_IMAGE"',
      '--output "type=docker,dest=${RUNNER_TEMP}/openclaw-standard.tar"',
    ]) {
      expect(buildRun, arg).toContain(arg);
    }
    expect(buildRun).toMatch(/docker buildx build[\s\S]*\n\s+\.\s*$/);
    expect(buildRun).not.toContain("--load");
    expect(buildRun).not.toContain("--push");
    expect(buildRun).not.toContain("cache-from");
    expect(buildRun).not.toContain("cache-to");
    expect(buildRun).not.toMatch(/docker (login|push)/);
  });

  it("loads the image in its own step, checks its architecture, and deletes the file", () => {
    expect(stepIndex("Load standard image into Docker")).toBe(
      stepIndex("Build standard image") + 1,
    );
    expect(loadStep?.if).toBeUndefined();
    expect(loadRun).toContain("set -euo pipefail");
    expect(loadRun).toContain('docker load --input "$RUNNER_TEMP/openclaw-standard.tar"');
    expect(loadRun).toContain(
      "docker image inspect --format '{{.Architecture}}' \"$STANDARD_IMAGE\"",
    );
    expect(loadRun).toContain('test "$architecture" = "${{ matrix.arch }}"');
    expect(loadRun.indexOf("docker load")).toBeLessThan(loadRun.indexOf("rm -f"));
    expect(loadRun.indexOf('test "$architecture"')).toBeLessThan(loadRun.indexOf("rm -f"));
    expect(loadRun).toContain("took");
  });

  it("prunes the buildx builder cache and keeps the base layout", () => {
    const run = pruneStep?.run ?? "";
    expect(run).toContain("docker buildx prune --all --force");
    expect(run).not.toContain("docker builder prune");
    expect(run).toContain('test -f "$RUNNER_TEMP/openclaw-base/index.json"');
    expect(run).not.toMatch(/rm [^\n]*openclaw-base/);
  });

  it("samples memory, swap, disk, and process names every 5 seconds in both steps", () => {
    expect(samplerRun).toContain("sleep 5");
    expect(samplerRun).toContain("free -m");
    expect(samplerRun).toContain("df -h /");
    expect(samplerRun).toContain("ps -eo comm=,rss= --sort=-rss | head -n 5");
    // The sampler must not call docker: a stalled daemon would stop the output.
    expect(samplerRun).not.toContain("docker");
    // Names only: no command lines or environments.
    expect(samplerRun).not.toMatch(/ps [^\n]*(args|cmd|command|e\b|eww)/);
    expect(samplerRun).not.toContain("/proc/");
    for (const run of [buildRun, loadRun]) {
      expect(run).toContain('. "$RUNNER_TEMP/sampler.sh"');
      expect(run).toContain("sampler &");
      expect(run).toContain('trap \'kill "$sampler_pid"');
      expect(run).not.toContain("docker system df");
    }
    expect(stepIndex("Write the resource sampler")).toBeLessThan(stepIndex("Build base image"));
  });

  it("keeps a sampler failure from failing a step and a step failure from passing", () => {
    // The sampler turns off errexit in its own background shell.
    expect(samplerRun).toMatch(/sampler\(\) \{\s*set \+e/);
    // The build and the load are the last commands that decide the exit code.
    const afterBuild = buildRun.slice(buildRun.indexOf("docker buildx build"));
    expect(afterBuild).not.toMatch(/\|\||;\s*true|\|\s*tee/);
    expect(loadRun).not.toMatch(/docker load[^\n]*(\|\||;\s*true|\|\s*tee)/);
    expect(buildStep?.if).toBeUndefined();
  });

  it("records runner state after the load, also on failure", () => {
    expect(recordStep?.if).toBe("always()");
    expect(stepIndex("Record runner state after the standard build")).toBeGreaterThan(
      stepIndex("Load standard image into Docker"),
    );
  });
});

// The release refuses an image above MAX_LAYERS, and the tools image adds its
// layers on top of the standard image (#70).
describe("OpenClaw standard image verify workflow layer count", () => {
  const layerName = "Check standard image layer count";
  const layerStep = steps[stepIndex(layerName)];
  const limitScript = "scripts/check-image-layer-count.sh";
  const maxLayers = Number(
    /^MAX_LAYERS=(\d+)$/m.exec(fs.readFileSync(path.join(repoRoot, limitScript), "utf8"))?.[1],
  );
  const toolsLayers = Number(layerStep?.env?.TOOLS_LAYERS);

  function runLayerCheck(count: string, script = `MAX_LAYERS=${maxLayers}\n`) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nemoclaw-standard-layers-"));
    try {
      fs.mkdirSync(path.join(dir, "bin"));
      fs.mkdirSync(path.join(dir, "scripts"));
      fs.writeFileSync(path.join(dir, limitScript), script);
      fs.writeFileSync(
        path.join(dir, "bin/docker"),
        `#!/bin/sh
[ "$*" = "image inspect --format {{len .RootFS.Layers}} standard:test" ] || exit 2
echo "${count}"
`,
        { mode: 0o755 },
      );
      return spawnSync("bash", ["-c", layerStep?.run ?? "exit 99"], {
        cwd: dir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: execTimeout(),
        env: {
          PATH: `${path.join(dir, "bin")}:${process.env.PATH}`,
          STANDARD_IMAGE: "standard:test",
          TOOLS_LAYERS: layerStep?.env?.TOOLS_LAYERS,
          ARCH: "arm64",
        },
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  it("reserves the layers that the last stage of Dockerfile.tools adds", () => {
    const instructions = dockerfileInstructions(
      fs.readFileSync(path.join(repoRoot, "Dockerfile.tools"), "utf8"),
    );
    const lastStage = instructions.map(({ keyword }) => keyword).lastIndexOf("FROM");
    const layers = instructions
      .slice(lastStage + 1)
      .filter(({ keyword }) => ["RUN", "COPY", "ADD", "WORKDIR"].includes(keyword));
    expect(toolsLayers).toBeGreaterThan(0);
    expect(toolsLayers).toBe(layers.length);
  });

  it("accepts an image at the limit and rejects one layer more", () => {
    const limit = maxLayers - toolsLayers;
    const atLimit = runLayerCheck(String(limit));
    expect(atLimit.status, atLimit.stdout + atLimit.stderr).toBe(0);
    const overLimit = runLayerCheck(String(limit + 1));
    expect(overLimit.status).toBe(1);
    expect(overLimit.stdout).toContain(`has ${limit + 1} layers; the limit is ${limit}`);
  });

  it("fails when it cannot read the limit or the layer count", () => {
    const noLimit = runLayerCheck("1", "#!/bin/sh\n");
    expect(noLimit.status).toBe(1);
    expect(noLimit.stdout).toContain("Cannot read MAX_LAYERS");
    const noCount = runLayerCheck("");
    expect(noCount.status).toBe(1);
    expect(noCount.stdout).toContain("Cannot read the image layer count");
  });

  it("runs right after the load and starts when the limit script changes", () => {
    expect(stepIndex(layerName)).toBe(stepIndex("Load standard image into Docker") + 1);
    expect(layerStep?.if).toBeUndefined();
    expect(layerStep).not.toHaveProperty("continue-on-error");
    expect(pullRequestPaths).toContain(limitScript);
  });
});

// Acceptance testing before a release needs the exact arm64 image that passed
// the checks. Only a manual run may export it, and only as an artifact.
describe("OpenClaw standard image verify workflow acceptance export", () => {
  const prepareName = "Prepare the arm64 acceptance image";
  const uploadName = "Upload the arm64 acceptance image";
  const prepareStep = steps[stepIndex(prepareName)];
  const uploadStep = steps[stepIndex(uploadName)];
  const allRuns = steps.map((step) => step.run ?? "").join("\n");

  it("does not export by default", () => {
    const input = workflow.on?.workflow_dispatch?.inputs?.export_image;
    expect(input?.type).toBe("boolean");
    expect(input?.default).toBe(false);
  });

  it("exports only from the arm64 job of a manual run with the input on", () => {
    expect(workflow.jobs?.verify?.env?.EXPORT_IMAGE).toBe(
      "${{ github.event_name == 'workflow_dispatch' && inputs.export_image && matrix.arch == 'arm64' }}",
    );
    expect(prepareStep?.if).toBe("env.EXPORT_IMAGE == 'true'");
    expect(uploadStep?.if).toBe("env.EXPORT_IMAGE == 'true'");
    // The input reaches the shell only through the environment.
    expect(allRuns).not.toMatch(/\$\{\{\s*(inputs|github\.event)\b/);
  });

  it("deletes the image file unless the run exports it", () => {
    expect(loadRun).toMatch(
      /if \[ "\$EXPORT_IMAGE" = "true" \]; then\n[^\n]*image-id\.txt"\nelse\n\s*rm -f "\$RUNNER_TEMP\/openclaw-standard\.tar"\nfi/,
    );
    expect(loadRun.indexOf("SHA256SUMS")).toBeLessThan(loadRun.indexOf("docker load --input"));
  });

  it("uploads after every check and only the file that was loaded and checked", () => {
    for (const check of [
      "Load standard image into Docker",
      "Check standard image layer count",
      "Check the OpenShell 0.1.x openclaw.json",
      "Validate the final openclaw.json with the image's OpenClaw",
      "Scan with Trivy",
      "Reject fixable CRITICAL and HIGH findings",
      "Check brew install under nested Landlock",
    ]) {
      expect(stepIndex(check), check).toBeGreaterThanOrEqual(0);
      expect(stepIndex(prepareName), check).toBeGreaterThan(stepIndex(check));
      expect(steps[stepIndex(check)]).not.toHaveProperty("continue-on-error");
    }
    expect(stepIndex(uploadName)).toBe(stepIndex(prepareName) + 1);
    expect(stepIndex(uploadName)).toBe(steps.length - 1);
    const run = prepareStep?.run ?? "";
    expect(run).toContain("set -euo pipefail");
    expect(run).toContain("sha256sum --check SHA256SUMS");
    expect(run).toContain('test "$image_id" = "$(cat "$export_dir/image-id.txt")"');
    expect(run).not.toMatch(/docker (buildx|build|save)/);
  });

  it("keeps the artifact for 3 days with the pinned action", () => {
    expect(uploadStep?.uses).toMatch(/^actions\/upload-artifact@[0-9a-f]{40}$/);
    expect(uploadStep?.with).toMatchObject({
      path: "${{ runner.temp }}/openclaw-acceptance-image",
      "if-no-files-found": "error",
      "retention-days": 3,
    });
  });

  it("has no registry login, push, secret, or write permission", () => {
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(workflow.jobs?.verify?.permissions).toBeUndefined();
    expect(allRuns).not.toMatch(/docker (login|push)|--push|imagetools create|push=true/);
    expect(steps.map((step) => step.uses ?? "").join("\n")).not.toContain("login-action");
    expect(JSON.stringify(workflow)).not.toMatch(/secrets\.|github\.token/);
  });
});
