// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyRemediatedInstalledOpenClawPlugin } from "../scripts/lib/openclaw-npm-remediation.mts";
import {
  applyMessagingBuildPhase,
  readMessagingBuildPlanFromEnv,
} from "../src/lib/messaging/applier/build/messaging-build-applier.mts";
import { testTimeout } from "./helpers/timeouts";
import {
  createOfficialPluginRepairFixture,
  type OfficialPluginId,
} from "./support/official-plugin-repair-fixture";

const repair = vi.hoisted(() => ({ skip: false }));

vi.mock("../scripts/lib/openclaw-npm-remediation.mts", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../scripts/lib/openclaw-npm-remediation.mts")>();
  return {
    ...original,
    remediateInstalledOfficialOpenClawPlugin: (
      request: Parameters<typeof original.remediateInstalledOfficialOpenClawPlugin>[0],
    ) => (repair.skip ? undefined : original.remediateInstalledOfficialOpenClawPlugin(request)),
  };
});

type Fixture = Awaited<ReturnType<typeof createOfficialPluginRepairFixture>>;

/** Paths are relative to the managed project's node_modules directory. */
const PLUGINS: readonly {
  readonly id: OfficialPluginId;
  readonly archive: string;
  readonly repaired: Readonly<Record<string, string>>;
}[] = [
  {
    id: "discord",
    archive: "ws-8.23.4",
    repaired: {
      "@openclaw/discord/node_modules/@discord/embedded-app-sdk/node_modules/zod": "4.6.6",
      "@openclaw/discord/node_modules/undici": "8.12.2",
      "@openclaw/discord/node_modules/ws": "8.23.4",
      "@openclaw/discord/node_modules/zod": "4.6.6",
    },
  },
  {
    id: "googlechat",
    archive: "zod-4.6.6",
    repaired: { "@openclaw/googlechat/node_modules/zod": "4.6.6" },
  },
  {
    id: "msteams",
    archive: "msal-node-7.1.0",
    repaired: {
      "@azure/msal-node": "7.1.0",
      "@azure/msal-node/node_modules/@azure/msal-common": "16.14.2",
      zod: "4.6.6",
    },
  },
  {
    id: "slack",
    archive: "proxy-addr-2.0.8",
    repaired: {
      "@openclaw/slack/node_modules/@slack/bolt/node_modules/body-parser": "2.4.0",
      "@openclaw/slack/node_modules/@slack/bolt/node_modules/proxy-addr": "2.0.8",
      "@openclaw/slack/node_modules/@slack/bolt/node_modules/qs": "6.16.1",
      "@openclaw/slack/node_modules/undici": "7.30.1",
      "@openclaw/slack/node_modules/ws": "8.23.4",
      "@openclaw/slack/node_modules/zod": "4.6.6",
    },
  },
  {
    id: "whatsapp",
    archive: "ws-8.23.4",
    repaired: { "@openclaw/whatsapp/node_modules/baileys/node_modules/ws": "8.23.4" },
  },
];

const roots: string[] = [];

async function fixtureFor(id: OfficialPluginId): Promise<Fixture> {
  const fixture = await createOfficialPluginRepairFixture(id);
  roots.push(fixture.root);
  return fixture;
}

function install(fixture: Fixture): void {
  applyMessagingBuildPhase(
    readMessagingBuildPlanFromEnv(fixture.env, "openclaw"),
    "agent-install",
    fixture.env,
  );
}

function installedVersion(fixture: Fixture, location: string): string {
  const manifest = path.join(fixture.project, "node_modules", location, "package.json");
  return JSON.parse(fs.readFileSync(manifest, "utf8")).version;
}

beforeEach(() => {
  repair.skip = false;
});

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe("messaging-build-applier.mts: installed channel plugin repair", () => {
  it.each(PLUGINS)(
    "replaces the vulnerable packages in the installed $id plugin (#122)",
    async ({ id, repaired }) => {
      const fixture = await fixtureFor(id);
      install(fixture);
      const versions = Object.fromEntries(
        Object.keys(repaired).map((location) => [location, installedVersion(fixture, location)]),
      );
      expect(versions).toEqual(repaired);
    },
    testTimeout(30_000),
  );

  it.each(PLUGINS)(
    "stops the build when a replacement archive for $id has changed (#122)",
    async ({ archive, id }) => {
      const fixture = await fixtureFor(id);
      fs.writeFileSync(path.join(fixture.archives, `${archive}.tgz`), "unreviewed bytes");
      expect(() => install(fixture)).toThrow(
        `OpenClaw official npm plugin ${id} dependency repair rejected the installed package`,
      );
    },
    testTimeout(30_000),
  );

  it.each(PLUGINS)(
    "stops the build when the published $id packages remain after repair (#122)",
    async ({ id }) => {
      const fixture = await fixtureFor(id);
      repair.skip = true;
      expect(() => install(fixture)).toThrow(
        `OpenClaw official npm plugin ${id} does not match the reviewed dependency versions and files after repair at `,
      );
    },
    testTimeout(30_000),
  );

  it.each(PLUGINS)(
    "detects a changed file or a missing package in the repaired $id plugin (#122)",
    async ({ id, repaired }) => {
      const fixture = await fixtureFor(id);
      install(fixture);
      const verify = () =>
        verifyRemediatedInstalledOpenClawPlugin(fixture.packageSpec, fixture.packageDirectory);
      expect(verify).not.toThrow();
      for (const location of Object.keys(repaired)) {
        const directory = path.join(fixture.project, "node_modules", location);
        const added = path.join(directory, "unreviewed.js");
        fs.writeFileSync(added, "");
        expect(verify, location).toThrow("is not the reviewed");
        fs.rmSync(added);
      }
      expect(verify).not.toThrow();
      const [location] = Object.keys(repaired);
      fs.rmSync(path.join(fixture.project, "node_modules", location!), { recursive: true });
      expect(verify).toThrow("is not the reviewed");
    },
    testTimeout(30_000),
  );

  it("detects a changed migrated SDK in the repaired Discord plugin (#122)", async () => {
    const fixture = await fixtureFor("discord");
    install(fixture);
    fs.writeFileSync(
      path.join(
        fixture.packageDirectory,
        "node_modules/@discord/embedded-app-sdk/output/unreviewed.js",
      ),
      "",
    );
    expect(() =>
      verifyRemediatedInstalledOpenClawPlugin(fixture.packageSpec, fixture.packageDirectory),
    ).toThrow("output does not match the reviewed migrated files");
  });

  it("rejects a repaired plugin whose manifest keeps the published version (#122)", async () => {
    const fixture = await fixtureFor("slack");
    install(fixture);
    const manifest = path.join(fixture.packageDirectory, "package.json");
    const metadata = JSON.parse(fs.readFileSync(manifest, "utf8"));
    metadata.dependencies.ws = "8.21.3";
    fs.writeFileSync(manifest, JSON.stringify(metadata));
    expect(() =>
      verifyRemediatedInstalledOpenClawPlugin(fixture.packageSpec, fixture.packageDirectory),
    ).toThrow("package.json does not declare the reviewed versions");
  });

  it("rejects a plugin version without a reviewed dependency contract (#122)", () => {
    expect(() =>
      verifyRemediatedInstalledOpenClawPlugin("@openclaw/slack@2026.9.3", "/unused"),
    ).toThrow("has no reviewed installed dependency contract");
  });

  it.each([
    ["no install path", () => undefined, "inspection did not report an install path"],
    [
      "an install path outside the state directory",
      (fixture: Fixture) => path.join(fixture.root, "source/node_modules/@openclaw/whatsapp"),
      "dependency repair rejected the installed package",
    ],
  ] as const)("stops the build when inspection reports %s (#122)", async (_label, at, message) => {
    const fixture = await fixtureFor("whatsapp");
    fixture.writeInspection(at(fixture));
    expect(() => install(fixture)).toThrow(message);
  });

  it("exits nonzero and names the plugin without printing paths (#122)", async () => {
    const fixture = await fixtureFor("whatsapp");
    fs.rmSync(path.join(fixture.archives, "ws-8.23.4.tgz"));
    const result = spawnSync(
      process.execPath,
      [
        "--experimental-strip-types",
        path.resolve(
          import.meta.dirname,
          "../src/lib/messaging/applier/build/messaging-build-applier.mts",
        ),
        "--agent",
        "openclaw",
        "--phase",
        "agent-install",
      ],
      { encoding: "utf8", env: fixture.env, timeout: 20_000 },
    );
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(
      "Official OpenClaw plugin 'whatsapp' dependency repair rejected the installed package.",
    );
    expect(result.stderr).not.toContain(fixture.archives);
  });
});
