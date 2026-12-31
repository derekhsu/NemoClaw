// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  type LockedArchive,
  lockedArchives,
} from "../scripts/checks/materialize-locked-npm-cache-seed.mts";
import {
  managedMessagingNestedOverridePaths,
  verifyManagedMessagingOfflineInstall,
} from "../scripts/checks/verify-managed-messaging-offline-install.mts";
import {
  PROXY_ADDR_INTEGRITY,
  PROXY_ADDR_TARBALL,
  SLACK_BODY_REPLACEMENTS,
  TEAMS_REPLACEMENTS,
  UNDICI_REPLACEMENTS,
  WEBSOCKET_REPLACEMENT,
} from "../scripts/lib/openclaw-npm-remediation.mts";

const repoRoot = path.join(import.meta.dirname, "..");
const dockerfile = fs.readFileSync(path.join(repoRoot, "Dockerfile"), "utf8");
const runtimeDirectory = path.join(
  repoRoot,
  "agents",
  "openclaw",
  "managed-image-messaging-runtime",
);
const runtimeManifest = JSON.parse(
  fs.readFileSync(path.join(runtimeDirectory, "package.json"), "utf8"),
);
const lockSource = fs.readFileSync(path.join(runtimeDirectory, "package-lock.json"), "utf8");
const runtimeLock = JSON.parse(lockSource);
const nestedOverrideLocations = managedMessagingNestedOverridePaths(runtimeManifest);

interface DockerArchivePin {
  archive: string;
  digest: string;
  resolved: string;
}

function dockerfileSection(startMarker: string, endMarker: string): string {
  const start = dockerfile.indexOf(startMarker);
  const end = dockerfile.indexOf(endMarker, start);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return dockerfile.slice(start, end);
}

function archivePins(section: string): DockerArchivePin[] {
  return [
    ...section.matchAll(
      /^ADD --chmod=0444 --checksum=sha256:([a-f0-9]{64}) (https:\/\/registry\.npmjs\.org\/\S+) \/([^/\s]+\.tgz)$/gmu,
    ),
  ].map((match) => ({ archive: match[3], digest: match[1], resolved: match[2] }));
}

function archiveIdentity(archive: LockedArchive | DockerArchivePin): string {
  return `${archive.archive}\n${archive.resolved}`;
}

describe("OpenClaw managed messaging offline image build", () => {
  it("pins the complete amd64 and arm64 lock graphs in architecture-selected stages", () => {
    const amd64Lock = lockedArchives(lockSource, { cpu: "x64", libc: "glibc", os: "linux" });
    const arm64Lock = lockedArchives(lockSource, {
      cpu: "arm64",
      libc: "glibc",
      os: "linux",
    });
    const amd64Names = new Set(amd64Lock.map(({ archive }) => archive));
    const arm64Names = new Set(arm64Lock.map(({ archive }) => archive));
    const commonLock = amd64Lock.filter(({ archive }) => arm64Names.has(archive));
    const amd64OnlyLock = amd64Lock.filter(({ archive }) => !arm64Names.has(archive));
    const arm64OnlyLock = arm64Lock.filter(({ archive }) => !amd64Names.has(archive));

    const commonPins = archivePins(
      dockerfileSection(
        "FROM scratch AS openclaw-managed-messaging-npm-common-archives",
        "FROM openclaw-managed-messaging-npm-common-archives AS openclaw-managed-messaging-npm-amd64-archives",
      ),
    );
    const amd64OnlyPins = archivePins(
      dockerfileSection(
        "FROM openclaw-managed-messaging-npm-common-archives AS openclaw-managed-messaging-npm-amd64-archives",
        "FROM openclaw-managed-messaging-npm-common-archives AS openclaw-managed-messaging-npm-arm64-archives",
      ),
    );
    const arm64OnlyPins = archivePins(
      dockerfileSection(
        "FROM openclaw-managed-messaging-npm-common-archives AS openclaw-managed-messaging-npm-arm64-archives",
        "FROM openclaw-managed-messaging-npm-${TARGETARCH}-archives AS openclaw-managed-messaging-npm-archives",
      ),
    );

    expect(commonPins.map(archiveIdentity)).toEqual(commonLock.map(archiveIdentity));
    expect(amd64OnlyPins.map(archiveIdentity)).toEqual(amd64OnlyLock.map(archiveIdentity));
    expect(arm64OnlyPins.map(archiveIdentity)).toEqual(arm64OnlyLock.map(archiveIdentity));
    expect(new Set(commonPins.map(({ digest }) => digest)).size).toBe(commonPins.length);
    expect(new Set(amd64OnlyPins.map(({ digest }) => digest)).size).toBe(amd64OnlyPins.length);
    expect(new Set(arm64OnlyPins.map(({ digest }) => digest)).size).toBe(arm64OnlyPins.length);
    expect(commonPins.length + amd64OnlyPins.length).toBe(amd64Lock.length);
    expect(commonPins.length + arm64OnlyPins.length).toBe(arm64Lock.length);
  });

  it("resolves only reviewed ws, domutils, cross-spawn, and undici versions outside plugin archives (#122)", () => {
    const resolved = Object.entries(
      runtimeLock.packages as Record<string, { inBundle?: boolean; version?: string }>,
    ).flatMap(([location, entry]) => {
      const name = location.match(/(?:^|\/)node_modules\/(ws|domutils|cross-spawn|undici)$/u)?.[1];
      return name && !entry.inBundle ? [`${name}@${entry.version}`] : [];
    });
    expect(resolved.sort()).toEqual([
      "cross-spawn@7.1.2",
      "domutils@4.1.0",
      "undici@8.12.2",
      "ws@8.23.4",
    ]);
  });

  it("locks the replacement archives for the 2026.9.2 messaging plugin remediations (#122)", () => {
    const lockedIntegrity = new Map(
      lockedArchives(lockSource, { cpu: "x64", libc: "glibc", os: "linux" }).map((archive) => [
        archive.resolved,
        archive.integrity,
      ]),
    );
    const replacements = [
      { integrity: PROXY_ADDR_INTEGRITY, tarball: PROXY_ADDR_TARBALL },
      ...SLACK_BODY_REPLACEMENTS,
      ...TEAMS_REPLACEMENTS,
      ...UNDICI_REPLACEMENTS,
      WEBSOCKET_REPLACEMENT,
    ];
    for (const { integrity, tarball } of replacements) {
      expect(lockedIntegrity.get(tarball), tarball).toBe(integrity);
    }
  });

  it("verifies and materializes the selected archives with networking disabled", () => {
    const cacheStage = dockerfileSection(
      "AS openclaw-managed-messaging-npm-cache-1",
      "FROM openclaw-managed-messaging-npm-cache-${NEMOCLAW_MANAGED_IMAGE_CAPABILITY_UNION}",
    );

    expect(dockerfile).toContain(
      "FROM openclaw-managed-messaging-npm-${TARGETARCH}-archives AS openclaw-managed-messaging-npm-archives",
    );
    expect(cacheStage).toContain(
      "COPY --from=openclaw-managed-messaging-npm-archives / /opt/nemoclaw-build-tools/npm-cache-seed/",
    );
    expect(cacheStage).toContain("RUN --network=none set -eu;");
    expect(cacheStage).toContain("--archive-directory /opt/nemoclaw-build-tools/npm-cache-seed");
    expect(cacheStage).toContain("NPM_CONFIG_OFFLINE=true npm ci");
    expect(cacheStage).toContain('--os linux --cpu "$npm_target_cpu" --libc glibc');
    // npm cache verify keeps a single entry per URL, so the packument Accept
    // variants must be seeded after verification or npm pack goes ENOTCACHED.
    expect(cacheStage).toContain(
      "verify-managed-messaging-offline-install.mts /opt/nemoclaw-build-tools/checks/",
    );
    expect(cacheStage.indexOf("verify-managed-messaging-offline-install.mts \\")).toBeGreaterThan(
      cacheStage.indexOf("NPM_CONFIG_OFFLINE=true npm ci"),
    );
    expect(cacheStage.indexOf("npm cache verify")).toBeGreaterThan(
      cacheStage.indexOf("NPM_CONFIG_OFFLINE=true npm ci"),
    );
    expect(cacheStage.indexOf("--packuments-only")).toBeGreaterThan(
      cacheStage.indexOf("npm cache verify"),
    );
    expect(cacheStage).not.toContain("--network=default");
    expect(cacheStage).not.toContain("else \\");
    expect(cacheStage).not.toContain("find /opt/nemoclaw-build-tools/npm-cache-seed");
  });

  it("rejects nested installed versions that differ from the reviewed lock", () => {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "managed-messaging-install-test-"));
    const writeInstalledVersion = (location: string, version: string) => {
      const packageDirectory = path.join(temporary, location);
      fs.mkdirSync(packageDirectory, { recursive: true });
      fs.writeFileSync(
        path.join(packageDirectory, "package.json"),
        `${JSON.stringify({ version })}\n`,
      );
    };
    try {
      expect(nestedOverrideLocations.length).toBeGreaterThan(0);
      for (const location of nestedOverrideLocations) {
        writeInstalledVersion(location, runtimeLock.packages[location].version);
      }
      verifyManagedMessagingOfflineInstall(
        path.join(runtimeDirectory, "package-lock.json"),
        temporary,
      );
      writeInstalledVersion(nestedOverrideLocations[0], "0.0.0");
      expect(() =>
        verifyManagedMessagingOfflineInstall(
          path.join(runtimeDirectory, "package-lock.json"),
          temporary,
        ),
      ).toThrow("managed messaging nested override mismatch");
    } finally {
      fs.rmSync(temporary, { recursive: true, force: true });
    }
  });
});
