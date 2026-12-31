// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  reviewedOpenClawPluginIntegrityByPackageSpec,
  reviewedOpenClawPluginTarballUrlByPackageSpec,
} from "../../src/lib/messaging/applier/build/messaging-build-applier.mts";
import { withLegacyMessagingPlanEnvDirect } from "../messaging-plan-test-helper";
import { writeSlackBundledParserFixture } from "./slack-remediation-fixture";

const VERSION = "2026.9.2";
const FIXTURES = path.resolve(import.meta.dirname, "../fixtures/npm");
const REPLACEMENT_ARCHIVES = [
  "body-parser-2.4.0",
  "msal-common-16.14.2",
  "msal-node-7.1.0",
  "proxy-addr-2.0.8",
  "qs-6.16.1",
  "undici-7.30.1",
  "undici-8.12.2",
  "ws-8.23.4",
  "zod-4.6.6",
];

export type OfficialPluginId = "discord" | "googlechat" | "msteams" | "slack" | "whatsapp";

function writePackage(
  directory: string,
  name: string,
  version: string,
  metadata: Record<string, unknown> = {},
): void {
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    path.join(directory, "package.json"),
    JSON.stringify({ name, version, ...metadata }),
  );
}

function extractPackage(archive: string, directory: string): void {
  fs.mkdirSync(directory, { recursive: true });
  execFileSync("tar", [
    "-xzf",
    path.join(FIXTURES, archive, `${archive}.tgz`),
    "--strip-components=1",
    "-C",
    directory,
  ]);
}

/** Write the published dependency layout that each repair accepts. */
const WRITE_PUBLISHED_PLUGIN: Record<OfficialPluginId, (modules: string, plugin: string) => void> =
  {
    discord: (_modules, plugin) => {
      const dependencies = path.join(plugin, "node_modules");
      const sdk = path.join(dependencies, "@discord/embedded-app-sdk");
      writePackage(plugin, "@openclaw/discord", VERSION, {
        dependencies: { undici: "8.10.2", ws: "8.21.3", zod: "4.4.3" },
      });
      extractPackage("ws-8.21.3", path.join(dependencies, "ws"));
      writePackage(path.join(dependencies, "undici"), "undici", "8.10.2");
      writePackage(path.join(dependencies, "zod"), "zod", "4.4.3");
      extractPackage("embedded-app-sdk-2.5.0", sdk);
      writePackage(path.join(sdk, "node_modules/zod"), "zod", "3.25.76");
    },
    googlechat: (_modules, plugin) => {
      writePackage(plugin, "@openclaw/googlechat", VERSION, { dependencies: { zod: "4.4.3" } });
      writePackage(path.join(plugin, "node_modules/zod"), "zod", "4.4.3");
    },
    msteams: (modules, plugin) => {
      writePackage(plugin, "@openclaw/msteams", VERSION, { dependencies: { zod: "4.4.3" } });
      writePackage(path.join(modules, "zod"), "zod", "4.4.3", { main: "package.json" });
      writePackage(path.join(modules, "@azure/identity"), "@azure/identity", "4.13.2", {
        dependencies: { "@azure/msal-node": "^5.1.5" },
      });
      writePackage(path.join(modules, "@microsoft/teams.apps"), "@microsoft/teams.apps", "2.0.15", {
        dependencies: { "@azure/msal-node": "^5.2.2" },
      });
      writePackage(path.join(modules, "@azure/msal-node"), "@azure/msal-node", "5.6.0", {
        dependencies: { "@azure/msal-common": "16.13.0", jsonwebtoken: "^9.0.0" },
        main: "package.json",
      });
    },
    slack: (_modules, plugin) => {
      const dependencies = path.join(plugin, "node_modules");
      const bolt = path.join(dependencies, "@slack/bolt");
      writePackage(plugin, "@openclaw/slack", VERSION, {
        bundledDependencies: ["@slack/bolt", "undici", "ws", "zod"],
        dependencies: { "@slack/bolt": "5.0.0", undici: "7.29.1", ws: "8.21.3", zod: "4.4.3" },
      });
      extractPackage("ws-8.21.3", path.join(dependencies, "ws"));
      writePackage(path.join(dependencies, "undici"), "undici", "7.29.1");
      writePackage(path.join(dependencies, "zod"), "zod", "4.4.3");
      writePackage(bolt, "@slack/bolt", "5.0.0", {
        dependencies: { express: "^5.0.0" },
        engines: { node: ">=20" },
        license: "MIT",
      });
      writePackage(path.join(bolt, "node_modules/express"), "express", "5.2.1", {
        dependencies: { "body-parser": "^2.2.1", "proxy-addr": "^2.0.7" },
        engines: { node: ">= 18" },
        license: "MIT",
      });
      writeSlackBundledParserFixture(plugin);
      extractPackage(
        "content-type-2.1.0",
        path.join(bolt, "node_modules/body-parser/node_modules/content-type"),
      );
      writePackage(path.join(bolt, "node_modules/proxy-addr"), "proxy-addr", "2.0.7", {
        dependencies: { forwarded: "0.2.0", "ipaddr.js": "1.9.1" },
        engines: { node: ">= 0.10" },
        license: "MIT",
      });
    },
    whatsapp: (_modules, plugin) => {
      const baileys = path.join(plugin, "node_modules/baileys");
      writePackage(plugin, "@openclaw/whatsapp", VERSION, {
        dependencies: { baileys: "7.0.0-rc14" },
      });
      writePackage(baileys, "baileys", "7.0.0-rc14", { dependencies: { ws: "^8.13.0" } });
      extractPackage("ws-8.21.3", path.join(baileys, "node_modules/ws"));
    },
  };

/**
 * Stage a published plugin behind fake `npm` and `openclaw` commands.
 * `openclaw plugins install` copies it into the managed project that OpenClaw would create.
 */
export async function createOfficialPluginRepairFixture(pluginId: OfficialPluginId) {
  // The repair compares real paths; macOS tmpdir() is a symlink.
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), `nemoclaw-${pluginId}-repair-`)),
  );
  try {
    const packageName = `@openclaw/${pluginId}`;
    const packageSpec = `${packageName}@${VERSION}`;
    const digest = createHash("sha256").update(packageName).digest("hex").slice(0, 10);
    const home = path.join(root, "home");
    const project = path.join(home, `.openclaw/npm/projects/openclaw-${pluginId}-${digest}`);
    const packageDirectory = path.join(project, "node_modules", packageName);
    const source = path.join(root, "source");
    const modules = path.join(source, "node_modules");
    WRITE_PUBLISHED_PLUGIN[pluginId](modules, path.join(modules, packageName));

    const archives = path.join(root, "archives");
    fs.mkdirSync(archives);
    for (const name of REPLACEMENT_ARCHIVES) {
      fs.copyFileSync(path.join(FIXTURES, name, `${name}.tgz`), path.join(archives, `${name}.tgz`));
    }

    const versionEnv = { OPENCLAW_VERSION: VERSION };
    const integrity = reviewedOpenClawPluginIntegrityByPackageSpec(versionEnv)[packageSpec]!;
    const inspection = path.join(root, "inspection.json");
    const writeInspection = (installPath: string | undefined): void =>
      fs.writeFileSync(
        inspection,
        JSON.stringify({
          plugin: { id: pluginId, trustedOfficialInstall: true },
          install: { source: "npm", resolvedSpec: packageSpec, integrity, installPath },
        }),
      );
    writeInspection(packageDirectory);

    const bin = path.join(root, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(
      path.join(bin, "npm"),
      [
        "#!/bin/sh",
        "set -eu",
        `test "$2" = "${packageSpec}"`,
        'case "$1:$3" in',
        `  view:dist.integrity) echo "${integrity}" ;;`,
        `  view:dist.tarball) echo "${reviewedOpenClawPluginTarballUrlByPackageSpec(versionEnv)[packageSpec]}" ;;`,
        "  pack:--pack-destination)",
        '    echo "plugin archive fixture" > "$4/plugin.tgz"',
        `    echo '[{"filename":"plugin.tgz","integrity":"${integrity}"}]' ;;`,
        "  *) exit 1 ;;",
        "esac",
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    fs.writeFileSync(
      path.join(bin, "openclaw"),
      [
        "#!/bin/sh",
        "set -eu",
        'case "$1:$2" in',
        `  plugins:install) mkdir -p "${project}"; cp -R "${source}/." "${project}/" ;;`,
        `  plugins:inspect) cat "${inspection}" ;;`,
        "  *) exit 1 ;;",
        "esac",
        "",
      ].join("\n"),
      { mode: 0o755 },
    );

    const env = await withLegacyMessagingPlanEnvDirect(
      {
        ...versionEnv,
        HOME: home,
        NEMOCLAW_MESSAGING_CHANNELS_B64: Buffer.from(
          JSON.stringify([pluginId === "msteams" ? "teams" : pluginId]),
        ).toString("base64"),
        NEMOCLAW_REVIEWED_NPM_ARCHIVE_DIR: archives,
        NEMOCLAW_TEAMS_CONFIG_B64: Buffer.from(
          JSON.stringify({ appId: "test-app", tenantId: "test-tenant", webhookPort: "3978" }),
        ).toString("base64"),
        PATH: `${bin}${path.delimiter}${process.env.PATH ?? "/usr/bin:/bin"}`,
      },
      "openclaw",
    );
    return { archives, env, packageDirectory, packageSpec, project, root, writeInspection };
  } catch (error) {
    fs.rmSync(root, { recursive: true, force: true });
    throw error;
  }
}
