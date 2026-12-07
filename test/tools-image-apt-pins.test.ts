// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Debian removes the previous version from trixie-security when it publishes a
// replacement, so related pins and the fixture version check must change
// together (#85, #92). These checks fail on a partial update.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const TOOLS = path.resolve(import.meta.dirname, "../tools/openclaw-tools-image");

function pins(file: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const line of fs.readFileSync(path.join(TOOLS, file), "utf8").split("\n")) {
    const entry = line.trim();
    if (!entry || entry.startsWith("#")) continue;
    const [name, version] = entry.split("=", 2);
    result.set(name, version);
  }
  return result;
}

describe("tools image apt pins (#92)", () => {
  it("pins chromium and chromium-common together and checks that release in the fixture", () => {
    const browser = pins("apt-packages-browser.txt");
    const chromium = browser.get("chromium");
    expect(chromium).toMatch(/^\d+\.\d+\.\d+\.\d+-/);
    expect(browser.get("chromium-common")).toBe(chromium);
    const upstream = chromium!.split("-")[0];
    const fixture = fs.readFileSync(path.join(TOOLS, "fixtures/run-phase3.sh"), "utf8");
    expect(fixture).toContain(`chromium --version | grep -F ${upstream}`);
  });

  it("pins every LibreOffice package at one version", () => {
    const apt = pins("apt-packages.txt");
    const versions = new Set(
      [...apt].filter(([name]) => name.startsWith("libreoffice-")).map(([, version]) => version),
    );
    expect(apt.has("libreoffice-core")).toBe(true);
    expect(versions.size).toBe(1);
  });
});
