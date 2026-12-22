// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

const CURRENT_PYTHON_HTMLPARSER_FIX_PACKAGE =
  "nemoclaw-python3.13-htmlparser-fix=3.13.5-2+deb13u5+nemoclaw1";
const PINNED_HERMES_BASE_PYTHON_HTMLPARSER_FIX_PACKAGE =
  "nemoclaw-python3.13-htmlparser-fix=3.13.5-2+deb13u4+nemoclaw1";
// The digest-pinned Hermes sandbox base predates this Debian update.
const PINNED_HERMES_BASE_SECURITY_PACKAGE_OVERRIDES: ReadonlyMap<string, string> = new Map([
  [CURRENT_PYTHON_HTMLPARSER_FIX_PACKAGE, PINNED_HERMES_BASE_PYTHON_HTMLPARSER_FIX_PACKAGE],
]);
const SHARED_LIBEXPAT_PACKAGE = "libexpat1=2.8.3-1";
// The OpenClaw (#19) and Hermes 0.1.x base images install the Debian security
// update. LibreOffice 26.8 in the Hermes tools image needs it (#95).
const OPENCLAW_LIBEXPAT_PACKAGE = "libexpat1=2.9.0-1~deb13u1";
const SHARED_ZLIB_PACKAGE = "zlib1g=1:1.3.dfsg+really1.3.1-1+b1+nemoclaw1";
// The OpenClaw base installs Debian's zlib and apt security updates, which
// supersede the NemoClaw zlib backport (CVE-2026-85091, CVE-2026-76844,
// CVE-2026-109518).
const OPENCLAW_ZLIB_PACKAGE = "zlib1g=1:1.3.dfsg+really1.3.1-1+deb13u1";
const OPENCLAW_SECURITY_PACKAGE_OVERRIDES: ReadonlyMap<string, string> = new Map([
  [SHARED_LIBEXPAT_PACKAGE, OPENCLAW_LIBEXPAT_PACKAGE],
  [SHARED_ZLIB_PACKAGE, OPENCLAW_ZLIB_PACKAGE],
]);

// Debian trixie-security updates for CVE-2026-124851 (libzstd1) and
// CVE-2026-150246 (login.defs, passwd). The OpenClaw and Hermes 0.1.x bases
// install them; remove the pins when the base image carries these versions or newer.
const DEBIAN_SECURITY_UPDATE_PACKAGES = [
  "libzstd1=1.5.7+dfsg-1+deb13u1",
  "login.defs=1:4.17.5-0+deb13u1",
  "passwd=1:4.17.5-0+deb13u1",
] as const;

const SANDBOX_BASE_SECURITY_PACKAGE_INVENTORY = [
  SHARED_ZLIB_PACKAGE,
  "libc6=2.41-12+deb13u6",
  "libc-bin=2.41-12+deb13u6",
  "bsdutils=1:2.41.5-0+deb13u1",
  "login=1:4.16.0-2+really2.41.5-0+deb13u1",
  "mount=2.41.5-0+deb13u1",
  "util-linux=2.41.5-0+deb13u1",
  "libblkid1=2.41.5-0+deb13u1",
  "liblastlog2-2=2.41.5-0+deb13u1",
  "libmount1=2.41.5-0+deb13u1",
  "libsmartcols1=2.41.5-0+deb13u1",
  "libuuid1=2.41.5-0+deb13u1",
  "libpcre2-8-0=10.46-1~deb13u3",
  "libsqlite3-0=3.46.1-7+deb13u2",
  "gzip=1.13-1+deb13u1",
  SHARED_LIBEXPAT_PACKAGE,
  "libonig5=6.9.9-1+b1",
  "libjq1=1.8.2-1",
  "jq=1.8.2-1",
  "vim-common=2:9.2.0858-1",
  "vim-tiny=2:9.2.0858-1",
  "libssh2-1t64=1.11.1-1+deb13u2+nemoclaw2",
  "libssl3t64=3.5.10-1~deb13u1",
  CURRENT_PYTHON_HTMLPARSER_FIX_PACKAGE,
  "perl-base=5.44.0-1nemoclaw1",
  "perl=5.44.0-1nemoclaw1",
] as const;

const PINNED_HERMES_BASE_SECURITY_PACKAGE_INVENTORY = SANDBOX_BASE_SECURITY_PACKAGE_INVENTORY.map(
  (packageSpec) => PINNED_HERMES_BASE_SECURITY_PACKAGE_OVERRIDES.get(packageSpec) ?? packageSpec,
);

const OPENCLAW_SANDBOX_BASE_SECURITY_PACKAGE_INVENTORY = [
  ...SANDBOX_BASE_SECURITY_PACKAGE_INVENTORY.map(
    (packageSpec) => OPENCLAW_SECURITY_PACKAGE_OVERRIDES.get(packageSpec) ?? packageSpec,
  ),
  "libevent-core-2.1-7t64=2.1.13-stable-1",
  "apt=3.0.4",
  "libapt-pkg7.0=3.0.4",
  ...DEBIAN_SECURITY_UPDATE_PACKAGES,
] as const;

/** Hermes 0.1.x base: the shared inventory with the Debian expat update (#95). */
const HERMES_01X_SANDBOX_BASE_SECURITY_PACKAGE_INVENTORY = [
  ...SANDBOX_BASE_SECURITY_PACKAGE_INVENTORY.map((packageSpec) =>
    packageSpec === SHARED_LIBEXPAT_PACKAGE ? OPENCLAW_LIBEXPAT_PACKAGE : packageSpec,
  ),
  ...DEBIAN_SECURITY_UPDATE_PACKAGES,
];

const SECURITY_INVENTORY_PROBE_OK = "nemoclaw-security-inventory-ok";
const SANDBOX_BASE_NODE_VERSION = "24.22.1";

// The reduced Launchable build context includes scripts/ but excludes src/.
// Keep this probe aligned with security-package-specs.ts via the integration test.
function securityInventoryProbe(
  packageInventory: readonly string[],
  compatibleInventory?: readonly string[],
): string {
  const expected = (specs: readonly string[]): string => {
    for (const spec of specs) {
      if (!/^[a-z0-9][a-z0-9+.-]*=[0-9A-Za-z.+:~_-]+$/.test(spec)) {
        throw new Error(`Invalid security package specification: ${spec}`);
      }
    }
    return `printf '%s\\n' "architecture=$arch" ${specs.map((spec) => `"${spec}"`).join(" ")} | cmp -s - "$security_inventory"`;
  };
  const comparison = compatibleInventory
    ? `{ ${expected(packageInventory)}; } || { ${expected(compatibleInventory)}; }`
    : expected(packageInventory);
  return [
    "set -eu",
    "security_inventory=/usr/local/share/nemoclaw/security-packages.txt",
    'arch="$(dpkg --print-architecture)"',
    'test -f "$security_inventory"',
    'test ! -L "$security_inventory"',
    `test "$(stat -c '%u:%g:%a' "$security_inventory")" = "0:0:444"`,
    comparison,
    // Node's bundled native libraries are outside dpkg and npm audit coverage.
    `test "$(node -p 'process.versions.node')" = "${SANDBOX_BASE_NODE_VERSION}"`,
    // Check installed packages after authenticating the complete file contents.
    // A current manifest alongside an obsolete library must not admit a base.
    'while IFS="=" read -r package version; do',
    '  if [ "$package" = architecture ]; then continue; fi',
    '  test "$(dpkg-query -W -f=\'${Version}\' "$package")" = "$version"',
    'done < "$security_inventory"',
    `printf '%s\\n' "${SECURITY_INVENTORY_PROBE_OK}"`,
  ].join("\n");
}

const [operation, profile, architecture] = process.argv.slice(2);
if (!["shared", "openclaw", "hermes-compatible", "hermes-01x"].includes(profile ?? "")) {
  throw new Error("Expected shared, openclaw, hermes-compatible, or hermes-01x package profile");
}
const inventory =
  profile === "openclaw"
    ? OPENCLAW_SANDBOX_BASE_SECURITY_PACKAGE_INVENTORY
    : profile === "hermes-01x"
      ? HERMES_01X_SANDBOX_BASE_SECURITY_PACKAGE_INVENTORY
      : SANDBOX_BASE_SECURITY_PACKAGE_INVENTORY;
switch (operation) {
  case "inventory":
    if (architecture !== "amd64" && architecture !== "arm64") {
      throw new Error("Expected amd64 or arm64 package architecture");
    }
    process.stdout.write([`architecture=${architecture}`, ...inventory, ""].join("\n"));
    break;
  case "probe":
    process.stdout.write(
      securityInventoryProbe(
        inventory,
        profile === "hermes-compatible" ? PINNED_HERMES_BASE_SECURITY_PACKAGE_INVENTORY : undefined,
      ) + "\n",
    );
    break;
  default:
    throw new Error("Expected inventory or probe operation");
}
