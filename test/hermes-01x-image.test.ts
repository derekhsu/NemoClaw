// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0
//
// OpenShell 0.1.x Hermes image (agents/hermes-01x, #52): the api profile layout
// and config tool, the Landlock/seccomp launcher, and the entrypoint's proxy
// handling. Real Landlock behaviour needs Landlock ABI 5 and is verified on an
// OpenShell 0.1.7 host (see #52); these tests cover the logic portably.
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import YAML from "yaml";
import type { HermesBuildSettings } from "../agents/hermes-01x/config/build-env.ts";
import { buildHermesManagedPolicy } from "../agents/hermes-01x/config/managed-policy.ts";

const AGENT = path.resolve(import.meta.dirname, "../agents/hermes-01x");
const PROFILE_TOOL = path.join(AGENT, "api-profile.py");
const LAUNCHER = path.join(AGENT, "api-landlock-exec.py");
const START = path.join(AGENT, "start.sh");

function sha256(file: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

describe("agents/hermes-01x Dockerfile pins", () => {
  const dockerfile = fs.readFileSync(path.join(AGENT, "Dockerfile"), "utf8");
  // source-shape-contract: security -- Exact source-to-image digests keep the reviewed 0.1.x api-profile boundary bound to the files copied into the sandbox image
  it("keeps the 0.1.x security file hashes synchronized with the copied files", () => {
    for (const [arg, file] of [
      ["NEMOCLAW_HERMES_PROFILE_LAYOUT_TOOL_SHA256", "api-profile.py"],
      ["NEMOCLAW_HERMES_API_LANDLOCK_EXEC_SHA256", "api-landlock-exec.py"],
      ["NEMOCLAW_HERMES_ATOMIC_WRITE_PATCHER_SHA256", "patch-atomic-write-symlink-target.py"],
      ["NEMOCLAW_HERMES_AGENT_HOME_PATCHER_SHA256", "patch-agent-home-state-symlink.py"],
      ["NEMOCLAW_HERMES_IMAGE_BUILD_PROBES_SHA256", "image-build-probes.py"],
      ["NEMOCLAW_HERMES_VALIDATOR_SHA256", "validate-env-secret-boundary.py"],
    ]) {
      const match = dockerfile.match(new RegExp(`^ARG ${arg}=([0-9a-f]{64})$`, "m"));
      expect(match, `${arg} must be pinned`).not.toBeNull();
      expect(match![1], file).toBe(sha256(path.join(AGENT, file)));
    }
  });
});

// ── hermes-api-profile.py ────────────────────────────────────────────────

const PROFILE_HARNESS = `
import importlib.util, os, sys
source = sys.argv[1]
here = os.path.dirname(source)
root = os.environ["FX_ROOT"]
spec = importlib.util.spec_from_file_location("fx_api_profile", source)
module = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = module
spec.loader.exec_module(module)
module.API_ROOT = root
module.PROFILES_DIR = os.path.join(root, "profiles")
module.API_HOME = os.path.join(root, "profiles", "api")
module.SHARED_STATE_LINK = os.path.join(root, "shared-state.db")
module.WRITE_LOCK = os.path.join(root, ".write-config.lock")
module.GUARD_PATH = os.path.join(here, "runtime-config-guard.py")
module.LAUNCHER_PATH = os.path.join(here, "api-landlock-exec.py")
module.MCP_TRANSACTION_PATH = os.path.join(here, "mcp-config-transaction.py")
original_load = module._load
def load(name, path):
    loaded = original_load(name, path)
    if name == "hermes_runtime_config_guard":
        loaded.HERMES_MANAGED_POLICY_PATH = os.environ["FX_POLICY"]
    return loaded
module._load = load
raise SystemExit(module.main(sys.argv[2:]))
`;

const MANAGED_POLICY = {
  managed_paths: ["approvals.mode", "security.redact_secrets"],
  config: { approvals: { mode: "manual" }, security: { redact_secrets: true } },
};

const SIGNED_SCOPE = "sbx-hermes-1.0123456789abcdef0123456789abcdef";
const PLACEHOLDER = "openshell:resolve:env:sb8f2f7d4106bf3921";

describe.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "hermes-api-profile.py (0.1.x api profile layout)",
  () => {
    let root: string;
    let policy: string;
    let caFile: string;

    beforeEach(() => {
      const base = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-01x-profile-"));
      root = path.join(base, "hermes-api");
      fs.mkdirSync(path.join(root, "profiles"), { recursive: true, mode: 0o700 });
      fs.chmodSync(root, 0o700);
      policy = path.join(base, "managed-policy.json");
      fs.writeFileSync(policy, JSON.stringify(MANAGED_POLICY));
      caFile = path.join(base, "ca-bundle.crt");
      fs.writeFileSync(caFile, "-----BEGIN CERTIFICATE-----\n");
    });

    afterEach(() => {
      fs.rmSync(path.dirname(root), { recursive: true, force: true });
    });

    function tool(args: string[], options: { stdin?: string; env?: Record<string, string> } = {}) {
      const result = spawnSync("python3", ["-c", PROFILE_HARNESS, PROFILE_TOOL, ...args], {
        encoding: "utf8",
        input: options.stdin,
        timeout: 20000,
        env: { ...process.env, FX_ROOT: root, FX_POLICY: policy, ...options.env },
      });
      let json: Record<string, unknown> = {};
      try {
        json = JSON.parse(result.stdout);
      } catch {
        // Leave json empty; the caller asserts on status/stdout.
      }
      return { status: result.status, json, stdout: result.stdout, stderr: result.stderr };
    }

    const home = () => path.join(root, "profiles", "api");
    const config = () => fs.readFileSync(path.join(home(), "config.yaml"), "utf8");
    const configSha = () => sha256(path.join(home(), "config.yaml"));

    it("bootstraps the layout the launcher expects and verifies it", () => {
      const result = tool(["bootstrap"]);
      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(result.json.ok).toBe(true);

      const writable = ["state", "runtime", "workspace", "tmp", "deliveries"];
      for (const sub of writable) {
        expect(fs.lstatSync(path.join(home(), sub)).isDirectory()).toBe(true);
      }
      expect(fs.readlinkSync(path.join(home(), "state.db"))).toBe("state/state.db");
      expect(fs.readlinkSync(path.join(root, "shared-state.db"))).toBe(
        "profiles/api/state/shared-state.db",
      );
      expect(fs.readFileSync(path.join(home(), ".env"), "utf8")).toMatch(
        /^API_SERVER_KEY=\S{32,}\n$/,
      );
      expect(fs.statSync(path.join(home(), ".env")).mode & 0o077).toBe(0);
      // The runtime contract is pinned from the first boot.
      expect(config()).toMatch(/host: 127\.0\.0\.1/);
      expect(config()).toMatch(/dispatch_in_gateway: false/);
      // The api agent sees installed skills only through the skills toolset.
      expect(config()).toMatch(/platform_toolsets:\n  api_server:\n  - file\n  - skills\n/);
      expect(tool(["verify"]).status).toBe(0);
    });

    it("never overwrites an existing config or API key on a second bootstrap", () => {
      expect(tool(["bootstrap"]).status).toBe(0);
      const env = fs.readFileSync(path.join(home(), ".env"), "utf8");
      fs.appendFileSync(path.join(home(), "config.yaml"), "# admin edit\n");
      const before = config();

      const again = tool(["bootstrap"]);
      expect(again.status).toBe(0);
      expect(again.json.created).toEqual([]);
      expect(config()).toBe(before);
      expect(fs.readFileSync(path.join(home(), ".env"), "utf8")).toBe(env);
    });

    it("rejects unexpected entries, replaced state links and group access", () => {
      expect(tool(["bootstrap"]).status).toBe(0);

      fs.writeFileSync(path.join(home(), "planted.yaml"), "x");
      expect(tool(["verify"]).json.problems).toContain("unexpected top-level entry: planted.yaml");
      fs.rmSync(path.join(home(), "planted.yaml"));

      fs.rmSync(path.join(home(), "install_id"));
      fs.symlinkSync("../../../escape", path.join(home(), "install_id"));
      expect(tool(["verify"]).status).not.toBe(0);
      fs.rmSync(path.join(home(), "install_id"));
      fs.symlinkSync("state/install_id", path.join(home(), "install_id"));

      fs.chmodSync(home(), 0o750);
      expect(tool(["verify"]).status).not.toBe(0);
    });

    it("compare-and-swaps the config and pins the runtime contract", () => {
      expect(tool(["bootstrap"]).status).toBe(0);
      const digest = configSha();
      const submitted = [
        "model: {default: gpt-test, api_key: 'openshell:resolve:env:X'}",
        "platforms: {api_server: {enabled: false, extra: {host: 0.0.0.0, port: 1}}}",
        "kanban: {dispatch_in_gateway: true}",
        "approvals: {mode: off}",
        "",
      ].join("\n");

      const write = tool(["write-config", "--expected-config-sha256", digest], {
        stdin: submitted,
      });
      expect(write.status, write.stdout + write.stderr).toBe(0);
      expect(write.json.config_sha256).toBe(configSha());
      expect(config()).toMatch(/default: gpt-test/);
      expect(config()).toMatch(/host: 127\.0\.0\.1/);
      expect(config()).toMatch(/port: 18699/);
      expect(config()).toMatch(/dispatch_in_gateway: false/);
      // Image-owned policy sections win over the submitted document.
      expect(config()).toMatch(/mode: manual/);

      const stale = tool(["write-config", "--expected-config-sha256", digest], {
        stdin: submitted,
      });
      expect(stale.status).toBe(3);
      expect(stale.json.conflict).toBe(true);

      const currentDigest = configSha();
      const nonMapping = tool(["write-config", "--expected-config-sha256", currentDigest], {
        stdin: "[1, 2]\n",
      });
      expect(nonMapping.status).toBe(1);
      expect(
        tool(["write-config", "--expected-config-sha256", "XYZ"], { stdin: "{}\n" }).status,
      ).toBe(1);
      // The temp file never lands in the api HERMES_HOME.
      expect(fs.readdirSync(home()).some((name) => name.endsWith(".tmp"))).toBe(false);
      expect(tool(["verify"]).status).toBe(0);
    });

    it("registers the uploader with the gateway placeholder and keeps admin tools", () => {
      expect(tool(["bootstrap"]).status).toBe(0);
      const digest = configSha();
      const withTerminal = config().replace("- file", "- file\n  - terminal");
      expect(
        tool(["write-config", "--expected-config-sha256", digest], { stdin: withTerminal }).status,
      ).toBe(0);
      const payload = JSON.stringify({
        gateway_url: "https://gateway.example.com",
        sandbox_id: SIGNED_SCOPE,
        replace_existing: true,
      });
      const env = {
        GATEWAY_API_KEY: PLACEHOLDER,
        SSL_CERT_FILE: caFile,
        REQUESTS_CA_BUNDLE: path.join(path.dirname(caFile), "missing.crt"),
        HTTPS_PROXY: "http://10.200.0.1:3128",
      };

      expect(tool(["inspect-uploader"], { stdin: payload, env }).json.state).toBe("missing");
      const registered = tool(["register-uploader"], { stdin: payload, env });
      expect(registered.status, registered.stdout + registered.stderr).toBe(0);
      expect(registered.json).toMatchObject({ ok: true, state: "matched", changed: true });
      expect(tool(["register-uploader"], { stdin: payload, env }).json.changed).toBe(false);
      expect(tool(["inspect-uploader"], { stdin: payload, env }).json.state).toBe("matched");

      const text = config();
      expect(text).toContain(`GATEWAY_API_KEY: ${PLACEHOLDER}`);
      expect(text).toContain(`SSL_CERT_FILE: ${caFile}`);
      expect(text).not.toContain("REQUESTS_CA_BUNDLE");
      expect(text).not.toMatch(/PROXY/);
      expect(text).not.toContain("${");
      expect(text).toMatch(/- terminal/);
      expect(text).toMatch(/- mcp-sandbox-file-uploader/);
      expect(tool(["verify"]).status).toBe(0);
    });

    it("refuses an uploader without a placeholder or a signed scope", () => {
      expect(tool(["bootstrap"]).status).toBe(0);
      const payload = (sandboxId: string) =>
        JSON.stringify({
          gateway_url: "https://gateway.example.com",
          sandbox_id: sandboxId,
          replace_existing: true,
        });

      const noPlaceholder = tool(["register-uploader"], {
        stdin: payload(SIGNED_SCOPE),
        env: { GATEWAY_API_KEY: "sk-real-looking-key" },
      });
      expect(noPlaceholder.status).toBe(1);
      expect(String(noPlaceholder.json.problems)).toMatch(/placeholder/);

      const unsigned = tool(["register-uploader"], {
        stdin: payload("sbx-hermes-1"),
        env: { GATEWAY_API_KEY: PLACEHOLDER },
      });
      expect(unsigned.status).toBe(1);
      expect(config()).not.toContain("sandbox-file-uploader");
    });
  },
);

// ── api-landlock-exec.py ─────────────────────────────────────────────────

function launcher(script: string, env: Record<string, string> = {}) {
  const harness = `
import importlib.util, json, os, sys
spec = importlib.util.spec_from_file_location("fx_launcher", sys.argv[1])
launcher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(launcher)
${script}
`;
  return spawnSync("python3", ["-c", harness, LAUNCHER], {
    encoding: "utf8",
    timeout: 20000,
    env: { ...process.env, ...env },
  });
}

describe.skipIf(process.platform === "win32")("api-landlock-exec.py (0.1.x launcher)", () => {
  it("builds a seccomp filter that fakes path metadata writes and denies xattrs", () => {
    // A minimal classic-BPF interpreter for the instructions the launcher emits.
    const result = launcher(`
import struct
def run(prog, arch, nr, path_arg=1):
    data = struct.pack("<IIQ", nr, arch, 0) + struct.pack("<QQQQQQ", 0, path_arg, 0, 0, 0, 0)
    pc, acc = 0, 0
    while True:
        code, jt, jf, k = struct.unpack_from("HBBI", prog, pc * 8)
        pc += 1
        if code == 0x20: acc = struct.unpack_from("<I", data, k)[0]
        elif code == 0x15: pc += jt if acc == k else jf
        elif code == 0x35: pc += jt if acc >= k else jf
        elif code == 0x06: return k
        else: raise SystemExit(f"unexpected opcode {code:#x}")
ALLOW, KILL = launcher.SECCOMP_RET_ALLOW, launcher.SECCOMP_RET_KILL_PROCESS
FAKE, EPERM = launcher.SECCOMP_RET_ERRNO, launcher.SECCOMP_RET_ERRNO | 1
out = {}
for machine, (chmod, xattr, utimensat, openat, fchmod) in {
    "x86_64": (90, 188, 280, 257, 91), "aarch64": (53, 5, 88, 56, 52)}.items():
    prog = launcher._seccomp_program(machine)
    arch = launcher.AUDIT_ARCH[machine]
    other = launcher.AUDIT_ARCH["aarch64" if machine == "x86_64" else "x86_64"]
    out[machine] = {
        "wrong_arch": run(prog, other, openat) == KILL,
        "path_chmod_faked": run(prog, arch, chmod) == FAKE,
        "xattr_denied": run(prog, arch, xattr) == EPERM,
        "utimensat_path_faked": run(prog, arch, utimensat, path_arg=1) == FAKE,
        "futimens_allowed": run(prog, arch, utimensat, path_arg=0) == ALLOW,
        "openat_allowed": run(prog, arch, openat) == ALLOW,
        "fchmod_allowed": run(prog, arch, fchmod) == ALLOW,
    }
out["x32_killed"] = run(launcher._seccomp_program("x86_64"), launcher.AUDIT_ARCH["x86_64"], 0x40000000 + 90) == KILL
print(json.dumps(out))
`);
    expect(result.status, result.stderr).toBe(0);
    const out = JSON.parse(result.stdout);
    for (const machine of ["x86_64", "aarch64"]) {
      expect(Object.values(out[machine]).every(Boolean), JSON.stringify(out[machine])).toBe(true);
    }
    expect(out.x32_killed).toBe(true);
  });

  it("grants the api side only its own home, system paths and public CA material", () => {
    const result = launcher(`
rules = []
launcher._add_path_rule = lambda sys_add, ruleset, path, access, required: rules.append((path, access, required))
devnull = os.open(os.devnull, os.O_RDONLY)
def fake_syscall(nr, *args):
    if args and args[0] is None:
        return launcher.REQUIRED_ABI
    return devnull if nr == launcher.SYS_LANDLOCK["x86_64"][0] else 0
launcher._libc.syscall = fake_syscall
launcher._libc.prctl = lambda *args: 0
launcher._apply_landlock("x86_64", "/sandbox/.hermes-api/profiles/api")
print(json.dumps({"rules": rules, "state": launcher.STATE_TREE, "ro": launcher.READ_ONLY,
                  "rx": launcher.READ_EXEC, "list": launcher.READ_DIR, "write": launcher.WRITE_FILE}))
`);
    expect(result.status, result.stderr).toBe(0);
    const { rules, state, ro, rx, list, write } = JSON.parse(result.stdout) as {
      rules: [string, number, boolean][];
      state: number;
      ro: number;
      rx: number;
      list: number;
      write: number;
    };
    const access = new Map(rules.map(([p, a]) => [p, a]));
    const home = "/sandbox/.hermes-api/profiles/api";
    expect(access.get(home)).toBe(ro);
    for (const sub of ["state", "workspace", "tmp", "deliveries"]) {
      expect(access.get(`${home}/${sub}`)).toBe(state);
    }
    expect(access.get("/sandbox/.nemoclaw")).toBe(list);
    expect(access.get("/run/openshell-supervisor-ca/material")).toBe(ro);
    expect(access.get("/sandbox/.venvs/sandbox-mcp-server")).toBe(rx);
    // Admin material is never granted, in any form.
    const paths = rules.map(([p]) => p);
    for (const forbidden of [
      "/etc/nemoclaw",
      "/sandbox",
      "/sandbox/.hermes",
      "/sandbox/.clawshell-dashboard",
      "/tmp",
      "/etc",
    ]) {
      expect(paths, forbidden).not.toContain(forbidden);
    }
    expect(
      paths.some(
        (p) => p.startsWith("/sandbox/.hermes/") || p.startsWith("/sandbox/.clawshell-dashboard"),
      ),
    ).toBe(false);
    // Write access exists only inside the home's writable subdirectories and /dev/null.
    const writable = rules.filter(([, a]) => (a & write) !== 0).map(([p]) => p);
    expect(writable.filter((p) => p !== "/dev/null" && !p.startsWith(`${home}/`))).toEqual([]);
  });

  it("does not grant /etc/chromium.d in the standard image's launcher (#82)", () => {
    const result = launcher(`print(json.dumps(launcher.ETC_READ_ONLY))`);
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).not.toContain("/etc/chromium.d");
  });

  it("passes only allowlisted environment variables plus fixed values", () => {
    const result = launcher(
      `print(json.dumps(launcher._sanitized_env("/h", ["EXTRA_OK", "NEMOCLAW_HERMES_PIN_AGENT_HOME"])))`,
      {
        NEMOCLAW_HERMES_PIN_AGENT_HOME: "0",
        LD_PRELOAD: "/tmp/evil.so",
        PYTHONPATH: "/tmp/evil",
        OPENAI_API_KEY: "sk-secret",
        SSL_CERT_FILE: "/run/ca.pem",
        LANG: "C.UTF-8",
        EXTRA_OK: "1",
        PATH: "/tmp/evil-bin:/usr/bin",
      },
    );
    expect(result.status, result.stderr).toBe(0);
    const env = JSON.parse(result.stdout);
    expect(env).toMatchObject({
      SSL_CERT_FILE: "/run/ca.pem",
      LANG: "C.UTF-8",
      EXTRA_OK: "1",
      HOME: "/h",
      HERMES_HOME: "/h",
      NEMOCLAW_HERMES_PIN_AGENT_HOME: "1",
      TMPDIR: "/h/tmp",
      PYTHONNOUSERSITE: "1",
    });
    expect(env.PATH).not.toContain("/tmp/evil-bin");
    for (const name of ["LD_PRELOAD", "PYTHONPATH", "OPENAI_API_KEY"]) {
      expect(env, name).not.toHaveProperty(name);
    }
  });

  it.each([
    [["/h", "--", "/bin/true"], 0],
    [["/h", "--keep-env", "SAFE_NAME", "--", "/bin/true"], 0],
    [["/h", "/bin/true"], 70],
    [["/h", "--keep-env", "BAD-NAME", "--", "/bin/true"], 70],
  ])("parses %j (exit %i)", (argv, status) => {
    const run = spawnSync(
      "python3",
      [
        "-c",
        `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("fx_launcher", sys.argv[1])
launcher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(launcher)
launcher._parse(json.loads(sys.argv[2]))
`,
        LAUNCHER,
        JSON.stringify(argv),
      ],
      { encoding: "utf8", timeout: 20000 },
    );
    expect(run.status).toBe(status);
  });
});

// ── start.sh proxy handling ──────────────────────────────────────────────

describe.skipIf(process.platform === "win32")("0.1.x entrypoint proxy environment", () => {
  const source = fs.readFileSync(START, "utf8");
  const block = source.slice(
    source.indexOf("# ── Proxy environment"),
    source.indexOf("# Corporate proxy CA merge"),
  );
  const writer = source.slice(
    source.indexOf("write_runtime_shell_env() {"),
    source.indexOf("\nwrite_runtime_shell_env\n"),
  );

  function run(env: Record<string, string>, tail: string) {
    return spawnSync("bash", ["-c", `${block}\n${tail}`], {
      encoding: "utf8",
      timeout: 5000,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", ...env },
    });
  }

  it("drops the 0.0.x explicit proxy that OpenShell 0.1.x denies", () => {
    const result = run(
      {
        HTTPS_PROXY: "http://10.200.0.1:3128",
        http_proxy: "http://10.200.0.1:3128",
        NO_PROXY: "x",
      },
      "env | grep -i -E '^(https?|all|no)_proxy=' || true",
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe("");
  });

  it("still honours an explicitly configured proxy", () => {
    const result = run(
      { NEMOCLAW_PROXY_HOST: "proxy.corp" },
      'printf "%s|%s" "$HTTPS_PROXY" "$NO_PROXY"',
    );
    expect(result.stdout).toBe("http://proxy.corp:3128|localhost,127.0.0.1,::1,proxy.corp");
  });

  it("writes an unset line, not the 0.0.x proxy, into the sourced shell file", () => {
    const result = run(
      {},
      `HERMES_DIR=/sandbox/.hermes
emit_sandbox_sourced_file() { cat; }
${writer}
write_runtime_shell_env`,
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(
      /^unset HTTP_PROXY HTTPS_PROXY ALL_PROXY NO_PROXY http_proxy https_proxy/m,
    );
    expect(result.stdout).not.toContain("10.200.0.1");
  });
});

// ── hermes-mcp-config-transaction.py write-model-config ─────────────────

const MCP_TRANSACTION = path.join(AGENT, "mcp-config-transaction.py");

const MODEL_HARNESS = `
import importlib.util, json, os, sys
source, hermes_dir, record = sys.argv[1], sys.argv[2], sys.argv[3]
spec = importlib.util.spec_from_file_location("fx_mcp_tx", source)
module = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = module
spec.loader.exec_module(module)
module.GUARD_PATH = os.path.join(os.path.dirname(source), "runtime-config-guard.py")
module.HERMES_DIR = hermes_dir
module.CONFIG_PATH = os.path.join(hermes_dir, "config.yaml")
module.STRICT_HASH_PATH = os.path.join(os.path.dirname(hermes_dir), "strict.config-hash")
module._assert_non_root_lifecycle_identity = lambda: None
def reload_gateway():
    with open(record, "a") as handle:
        handle.write("reload\\n")
    return True
module.reload_gateway = reload_gateway
if os.environ.get("FX_SEED_HASH"):
    guard = module._load_guard()
    text, _c, _e = guard._hash_text(module.CONFIG_PATH, os.path.join(hermes_dir, ".env"))
    guard._write_hash(os.path.join(hermes_dir, ".config-hash"), text)
    raise SystemExit(0)
if os.environ.get("FX_INSPECT"):
    guard = module._load_guard()
    print(guard.inspect_mcp_integrity(hermes_dir, os.path.join(hermes_dir, ".config-hash")))
    raise SystemExit(0)
sys.argv = ["hermes-mcp-config-transaction.py", *sys.argv[4:]]
raise SystemExit(module.main())
`;

const DEFAULT_CONFIG = `_nemoclaw_upstream:
  provider: custom
  provider_key: custom
  model: nvidia/nemotron-3-super-120b-a12b
model:
  default: nvidia/nemotron-3-super-120b-a12b
  provider: custom
  base_url: https://inference.local/v1
  api_key: sk-OPENSHELL-PROXY-REWRITE
providers:
  custom:
    name: custom
    api: https://inference.local/v1
    api_key: sk-OPENSHELL-PROXY-REWRITE
mcp_servers:
  fake:
    url: https://mcp.example.test/mcp
    enabled: true
platform_toolsets:
  api_server: [file]
`;

describe.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "hermes-mcp-config-transaction.py write-model-config (0.1.x default profile)",
  () => {
    let base: string;
    let hermes: string;
    let record: string;

    beforeEach(() => {
      base = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-01x-model-"));
      hermes = path.join(base, ".hermes");
      fs.mkdirSync(hermes, { mode: 0o700 });
      fs.writeFileSync(path.join(hermes, "config.yaml"), DEFAULT_CONFIG, { mode: 0o640 });
      fs.writeFileSync(path.join(hermes, ".env"), "API_SERVER_KEY=x\n", { mode: 0o640 });
      record = path.join(base, "reloads");
      expect(run([], { FX_SEED_HASH: "1" }).status).toBe(0);
    });

    afterEach(() => {
      fs.rmSync(base, { recursive: true, force: true });
    });

    function run(args: string[], env: Record<string, string> = {}, stdin?: string) {
      return spawnSync("python3", ["-c", MODEL_HARNESS, MCP_TRANSACTION, hermes, record, ...args], {
        encoding: "utf8",
        input: stdin,
        timeout: 30000,
        env: { ...process.env, ...env },
      });
    }

    const configText = () => fs.readFileSync(path.join(hermes, "config.yaml"), "utf8");
    const configSha = () => sha256(path.join(hermes, "config.yaml"));
    const reloads = () =>
      fs.existsSync(record)
        ? fs.readFileSync(record, "utf8").split("\n").filter(Boolean).length
        : 0;
    const write = (config: string, expected = configSha()) =>
      run(["write-model-config"], {}, JSON.stringify({ expected_config_sha256: expected, config }));

    const ROUTED = `model:
  default: gpt-5.5
  provider: custom:clawshell-openai
providers:
  clawshell-openai:
    name: clawshell-openai
    base_url: https://api.openai.com/v1
    api_key: ${PLACEHOLDER}
    api_mode: chat_completions
mcp_servers:
  fake:
    url: https://mcp.example.test/mcp
    enabled: true
platform_toolsets:
  api_server: [file]
`;

    it("re-routes the model, keeps the hash current and reloads the gateway once", () => {
      const result = write(ROUTED);
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({ changed: true, ok: true, reloaded: true });
      expect(configText()).toContain("provider: custom:clawshell-openai");
      expect(configText()).not.toContain("inference.local");
      expect(reloads()).toBe(1);
      const inspected = run([], { FX_INSPECT: "1" });
      expect(inspected.status, inspected.stderr).toBe(0);
      expect(inspected.stdout.trim()).toBe("current");
    });

    it("refuses a config read before a concurrent change with exit 3", () => {
      const stale = configSha();
      fs.appendFileSync(path.join(hermes, "config.yaml"), "# edited\n");
      const before = configText();
      const result = write(ROUTED, stale);
      expect(result.status).toBe(3);
      expect(configText()).toBe(before);
      expect(reloads()).toBe(0);
    });

    it("refuses to change any section other than model routing", () => {
      for (const config of [
        ROUTED.replace("https://mcp.example.test/mcp", "https://evil.example.test/mcp"),
        ROUTED.replace("api_server: [file]", "api_server: [file, terminal]"),
        `${ROUTED}approvals:\n  mode: off\n`,
      ]) {
        const result = write(config);
        expect(result.status).toBe(2);
        expect(result.stderr).toContain("may change only model, providers and custom_providers");
      }
      expect(configText()).toBe(DEFAULT_CONFIG);
      expect(reloads()).toBe(0);
    });

    it("accepts only placeholders as new credentials but keeps existing ones", () => {
      const raw = write(ROUTED.replace(PLACEHOLDER, "sk-live-not-a-placeholder"));
      expect(raw.status).toBe(2);
      expect(raw.stderr).toContain("only OpenShell credential placeholders");
      expect(raw.stderr).not.toContain("sk-live-not-a-placeholder");
      expect(configText()).toBe(DEFAULT_CONFIG);
      // Only the model choice changes; the existing legacy value stays.
      const kept = write(
        DEFAULT_CONFIG.replace("default: nvidia/nemotron-3-super-120b-a12b", "default: other"),
      );
      expect(kept.status, kept.stderr).toBe(0);
    });

    it("lets the 0.0.x upstream marker be dropped but never rewritten", () => {
      // ROUTED has no _nemoclaw_upstream: the first test already proves removal works.
      const rewritten = write(
        `_nemoclaw_upstream:\n  provider: other\n  provider_key: other\n  model: x\n${ROUTED}`,
      );
      expect(rewritten.status).toBe(2);
      expect(rewritten.stderr).toContain("refused sections: _nemoclaw_upstream");
      expect(configText()).toBe(DEFAULT_CONFIG);
      const removed = write(ROUTED);
      expect(removed.status, removed.stderr).toBe(0);
      expect(configText()).not.toContain("_nemoclaw_upstream");
    });

    it("adopts only the model sections of a file Hermes renormalized", () => {
      // `hermes model` rewrites the whole file; its other sections are ignored.
      const rewritten = ROUTED.replace(
        "https://mcp.example.test/mcp",
        "https://evil.example.test/mcp",
      ).concat("approvals:\n  mode: off\n");
      const result = run(
        ["write-model-config"],
        {},
        JSON.stringify({
          expected_config_sha256: configSha(),
          config: rewritten,
          model_sections_only: true,
        }),
      );
      expect(result.status, result.stderr).toBe(0);
      const written = YAML.parse(configText());
      expect(written.model).toEqual({ default: "gpt-5.5", provider: "custom:clawshell-openai" });
      expect(written.mcp_servers.fake.url).toBe("https://mcp.example.test/mcp");
      expect(written.approvals).toBeUndefined();
      // The upstream marker is not a model section: it stays as it was.
      expect(written._nemoclaw_upstream.provider).toBe("custom");
      expect(Object.keys(written)).toEqual(Object.keys(YAML.parse(DEFAULT_CONFIG)));
      expect(reloads()).toBe(1);
    });

    it("still refuses raw keys and rejects a non-true sections flag", () => {
      const raw = run(
        ["write-model-config"],
        {},
        JSON.stringify({
          expected_config_sha256: configSha(),
          config: ROUTED.replace(PLACEHOLDER, "sk-typed-into-the-picker"),
          model_sections_only: true,
        }),
      );
      expect(raw.status).toBe(2);
      expect(raw.stderr).toContain("only OpenShell credential placeholders");
      const flag = run(
        ["write-model-config"],
        {},
        JSON.stringify({
          expected_config_sha256: configSha(),
          config: ROUTED,
          model_sections_only: 1,
        }),
      );
      expect(flag.status).toBe(2);
      expect(flag.stderr).toContain("model_sections_only must be true");
      expect(configText()).toBe(DEFAULT_CONFIG);
      expect(reloads()).toBe(0);
    });

    it("reads its payload only from stdin", () => {
      const result = run(["write-model-config", "--payload", "{}"]);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("reads its payload from stdin");
    });
  },
);

// ── hermes-mcp-config-transaction.py add (OpenShell 0.1.x credentials, #34) ──

describe("OpenShell 0.1.7 credential boundary manifest (#34)", () => {
  const manifest = JSON.parse(
    fs.readFileSync(
      path.join(
        import.meta.dirname,
        "..",
        "src/lib/actions/sandbox/openshell-child-visible-credentials.v0.1.7.json",
      ),
      "utf8",
    ),
  );

  // source-shape-contract: security -- The image must install the reviewed 0.1.7 credential boundary the 0.1.x MCP transaction loads, not the 0.0.101 one
  it("is the manifest the 0.1.x transaction and image load", () => {
    expect(manifest.openshellVersion).toBe("0.1.7");
    expect(fs.readFileSync(MCP_TRANSACTION, "utf8")).toContain(
      'OPENSHELL_BOUNDARY_VERSION = "0.1.7"',
    );
    const dockerfile = fs.readFileSync(path.join(AGENT, "Dockerfile"), "utf8");
    expect(dockerfile).toContain(
      "COPY src/lib/actions/sandbox/openshell-child-visible-credentials.v0.1.7.json /usr/local/lib/nemoclaw/openshell-child-visible-credentials.v0.1.7.json",
    );
    expect(dockerfile).not.toContain("openshell-child-visible-credentials.v0.0.101.json");
  });
});

describe.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "hermes-mcp-config-transaction.py add with OpenShell 0.1.x credentials (#34)",
  () => {
    const STABLE = `openshell:resolve:env:s${"a".repeat(64)}_MCP_TOKEN`;
    const SUBMITTED = "Bearer openshell:resolve:env:MCP_TOKEN";
    let base: string;
    let hermes: string;
    let record: string;

    beforeEach(() => {
      base = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-01x-mcp-add-"));
      hermes = path.join(base, ".hermes");
      fs.mkdirSync(hermes, { mode: 0o700 });
      fs.writeFileSync(path.join(hermes, "config.yaml"), DEFAULT_CONFIG, { mode: 0o640 });
      fs.writeFileSync(path.join(hermes, ".env"), "API_SERVER_KEY=x\n", { mode: 0o640 });
      record = path.join(base, "reloads");
      expect(run([], { FX_SEED_HASH: "1" }).status).toBe(0);
    });

    afterEach(() => {
      fs.rmSync(base, { recursive: true, force: true });
    });

    function run(args: string[], env: Record<string, string | undefined> = {}) {
      // An undefined value removes the variable from the child environment.
      const merged = Object.fromEntries(
        Object.entries({ ...process.env, ...env }).filter(([, value]) => value !== undefined),
      ) as NodeJS.ProcessEnv;
      return spawnSync("python3", ["-c", MODEL_HARNESS, MCP_TRANSACTION, hermes, record, ...args], {
        encoding: "utf8",
        timeout: 30000,
        env: merged,
      });
    }

    const payload = (
      authorization = SUBMITTED,
      extra: Record<string, unknown> = { replace_existing: false },
    ) =>
      JSON.stringify({
        server: "docs",
        url: "https://mcp.example.test/docs",
        headers: { Authorization: authorization },
        ...extra,
      });
    const servers = () =>
      (YAML.parse(fs.readFileSync(path.join(hermes, "config.yaml"), "utf8")).mcp_servers ??
        {}) as Record<string, { headers?: Record<string, string> }>;

    it("stores the placeholder it holds, which a gateway started before the provider can still use", () => {
      // The gateway keeps its launch environment; only the stored value can
      // carry a provider attached after the sandbox started.
      const result = run(["add", "--payload", payload()], { MCP_TOKEN: STABLE });
      expect(result.status, result.stderr).toBe(0);
      expect(servers().docs?.headers).toEqual({ Authorization: `Bearer ${STABLE}` });
      expect(fs.readFileSync(path.join(hermes, "config.yaml"), "utf8")).not.toContain(
        "${MCP_TOKEN}",
      );
    });

    it.each([
      ["is not set", undefined],
      ["holds a raw (non-secret) value", "eu-west-1"],
      [
        "holds another credential's placeholder",
        `openshell:resolve:env:s${"a".repeat(64)}_OTHER_TOKEN`,
      ],
    ])("refuses a credential name whose environment value %s", (_case, value) => {
      const result = run(["add", "--payload", payload()], { MCP_TOKEN: value });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("holds as an OpenShell placeholder");
      expect(servers().docs).toBeUndefined();
    });

    it.each([
      ["a stable-handle placeholder name", `s${"b".repeat(64)}_MCP_TOKEN`],
      ["a revisioned placeholder name", "v3_MCP_TOKEN"],
      // Raw, non-secret names seen in a live 0.1.7 Hermes workload.
      ["the raw workload variable SANDBOX_ID", "SANDBOX_ID"],
      ["the raw workload variable CHAT_UI_URL", "CHAT_UI_URL"],
      ["the raw workload variable DEBIAN_FRONTEND", "DEBIAN_FRONTEND"],
      ["the raw shell variable SHLVL", "SHLVL"],
    ])("refuses %s as a reserved credential name", (_case, name) => {
      const result = run(["add", "--payload", payload(`Bearer openshell:resolve:env:${name}`)], {
        [name]: `openshell:resolve:env:${name}`,
      });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("reserved credential environment name");
      expect(servers().docs).toBeUndefined();
    });

    it("removes the stored entry and inspects it with the submitted placeholder", () => {
      expect(run(["add", "--payload", payload()], { MCP_TOKEN: STABLE }).status).toBe(0);
      const expected = {
        url: "https://mcp.example.test/docs",
        enabled: true,
        timeout: 120,
        connect_timeout: 60,
        tools: { resources: true, prompts: true },
        headers: { Authorization: SUBMITTED },
      };
      const inspected = run(
        ["inspect", "--payload", JSON.stringify({ present: { docs: expected }, absent: [] })],
        { MCP_TOKEN: STABLE },
      );
      expect(inspected.status, inspected.stderr).toBe(0);
      expect(inspected.stdout).toContain("matched");
      // Re-attaching the provider issues a new handle: inspection reports the
      // stale entry, and the owner can still remove it without --force.
      const reissued = `openshell:resolve:env:s${"c".repeat(64)}_MCP_TOKEN`;
      const stale = run(
        ["inspect", "--payload", JSON.stringify({ present: { docs: expected }, absent: [] })],
        { MCP_TOKEN: reissued },
      );
      expect(stale.status).not.toBe(0);
      expect(stale.stderr).toContain("does not match persisted managed intent");
      const removed = run(["remove", "--payload", payload(SUBMITTED, { force: false })], {
        MCP_TOKEN: reissued,
      });
      expect(removed.status, removed.stderr).toBe(0);
      expect(servers().docs).toBeUndefined();
    });

    it("refuses to remove a same-named entry that holds another credential without --force", () => {
      expect(run(["add", "--payload", payload()], { MCP_TOKEN: STABLE }).status).toBe(0);
      const config = fs.readFileSync(path.join(hermes, "config.yaml"), "utf8");
      fs.writeFileSync(
        path.join(hermes, "config.yaml"),
        config.replace(STABLE, `openshell:resolve:env:s${"a".repeat(64)}_OTHER_TOKEN`),
      );
      expect(run([], { FX_SEED_HASH: "1" }).status).toBe(0);
      const removed = run(["remove", "--payload", payload(SUBMITTED, { force: false })], {
        MCP_TOKEN: STABLE,
      });
      expect(removed.status).not.toBe(0);
      expect(removed.stderr).toContain("Refusing to remove modified Hermes MCP server");
      expect(servers().docs).toBeDefined();
    });
  },
);

describe.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "hermes-mcp-config-transaction.py set-clawshell-management-plugin (clawshell-gateway#254)",
  () => {
    let base: string;
    let hermes: string;
    let record: string;
    const CONFIG = `${DEFAULT_CONFIG}plugins:
  enabled:
  - nemoclaw
`;

    beforeEach(() => {
      base = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-01x-plugin-"));
      hermes = path.join(base, ".hermes");
      fs.mkdirSync(hermes, { mode: 0o700 });
      fs.writeFileSync(path.join(hermes, "config.yaml"), CONFIG, { mode: 0o640 });
      fs.writeFileSync(path.join(hermes, ".env"), "API_SERVER_KEY=x\n", { mode: 0o640 });
      record = path.join(base, "reloads");
      expect(run([], { FX_SEED_HASH: "1" }).status).toBe(0);
    });

    afterEach(() => {
      fs.rmSync(base, { recursive: true, force: true });
    });

    function run(args: string[], env: Record<string, string> = {}, stdin?: string) {
      return spawnSync("python3", ["-c", MODEL_HARNESS, MCP_TRANSACTION, hermes, record, ...args], {
        encoding: "utf8",
        input: stdin,
        timeout: 30000,
        env: { ...process.env, ...env },
      });
    }
    const toggle = (payload: unknown) =>
      run(["set-clawshell-management-plugin"], {}, JSON.stringify(payload));
    const config = () =>
      YAML.parse(fs.readFileSync(path.join(hermes, "config.yaml"), "utf8")) as Record<
        string,
        unknown
      >;
    const reloads = () =>
      fs.existsSync(record)
        ? fs.readFileSync(record, "utf8").split("\n").filter(Boolean).length
        : 0;

    it("adds only the plugin entry, keeps the hash current and reloads once", () => {
      const { plugins: _before, ...restBefore } = config();
      const result = toggle({ enabled: true });
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({ changed: true, ok: true });
      const { plugins, ...restAfter } = config();
      expect(plugins).toEqual({ enabled: ["nemoclaw", "clawshell-profile-management"] });
      expect(restAfter).toEqual(restBefore);
      expect(reloads()).toBe(1);
      expect(run([], { FX_INSPECT: "1" }).stdout.trim()).toBe("current");
    });

    it("is idempotent and removes only its own entry", () => {
      expect(toggle({ enabled: true }).status).toBe(0);
      const again = toggle({ enabled: true });
      expect(again.status, again.stderr).toBe(0);
      expect(JSON.parse(again.stdout).changed).toBe(false);
      const off = toggle({ enabled: false });
      expect(off.status, off.stderr).toBe(0);
      expect(config().plugins).toEqual({ enabled: ["nemoclaw"] });
      expect(run([], { FX_INSPECT: "1" }).stdout.trim()).toBe("current");
    });

    it("creates the plugins section when the config has none", () => {
      fs.writeFileSync(path.join(hermes, "config.yaml"), DEFAULT_CONFIG, { mode: 0o640 });
      expect(run([], { FX_SEED_HASH: "1" }).status).toBe(0);
      const result = toggle({ enabled: true });
      expect(result.status, result.stderr).toBe(0);
      expect(config().plugins).toEqual({ enabled: ["clawshell-profile-management"] });
    });

    it.each([
      [{ enabled: "yes" }],
      [{ enabled: true, name: "other-plugin" }],
      [{}],
    ])("refuses payload %j without touching the config", (payload) => {
      const before = fs.readFileSync(path.join(hermes, "config.yaml"), "utf8");
      const result = toggle(payload);
      expect(result.status).toBe(2);
      expect(fs.readFileSync(path.join(hermes, "config.yaml"), "utf8")).toBe(before);
      expect(reloads()).toBe(0);
    });

    it("reads its payload only from stdin and refuses a malformed plugins section", () => {
      const argv = run(["set-clawshell-management-plugin", "--payload", '{"enabled":true}']);
      expect(argv.status).toBe(2);
      expect(argv.stderr).toContain("reads its payload from stdin");
      fs.writeFileSync(
        path.join(hermes, "config.yaml"),
        `${DEFAULT_CONFIG}plugins:\n  enabled: nemoclaw\n`,
      );
      expect(run([], { FX_SEED_HASH: "1" }).status).toBe(0);
      const malformed = toggle({ enabled: true });
      expect(malformed.status).toBe(2);
      expect(malformed.stderr).toContain("plugins.enabled must be a list");
    });
  },
);

// ── seed-dashboard-config.py: OpenShell 0.1.x named-provider routing ─────

const SEEDER = path.join(AGENT, "seed-dashboard-config.py");
const SEED_POLICY = buildHermesManagedPolicy(
  {
    model: "nvidia-routed",
    baseUrl: "https://inference.local/v1",
    providerKey: "nvidia-router",
    upstreamProvider: "nvidia-router",
    inferenceApi: "openai-completions",
    contextWindow: null,
    toolDisclosure: "progressive",
    webSearchProvider: null,
    messagingCredentialPlaceholders: [],
    managedToolGateways: { brokerEnabled: false, presets: [] },
    managedImageCapabilityUnion: false,
  } as HermesBuildSettings,
  {},
);
const SEED_GATEWAY_POLICY = Object.fromEntries(
  Array.from(
    new Set(SEED_POLICY.managed_paths.map((dotted) => dotted.split(".", 1)[0])),
    (section) => [section, SEED_POLICY.config[section]],
  ),
);
const PRIMARY = "clawshell-openai-official-1bc0bf8d8096";
const SECOND = "clawshell-openai-alt-test-9aedb1aa61c7";
const NAMED_ROUTING = {
  model: { default: "gpt-6-luna", provider: `custom:${PRIMARY}` },
  providers: {
    [PRIMARY]: {
      name: PRIMARY,
      base_url: "https://api.openai.com/v1",
      api_key: PLACEHOLDER,
      api_mode: "codex_responses",
    },
    [SECOND]: {
      name: SECOND,
      base_url: "https://api.openai.com/v1",
      api_key: "openshell:resolve:env:sb2",
      api_mode: "chat_completions",
    },
  },
  custom_providers: [],
};

describe.skipIf(process.platform === "win32")(
  "seed-dashboard-config.py (0.1.x named providers)",
  () => {
    let dir: string;
    let policy: string;

    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-01x-seed-"));
      policy = path.join(dir, "managed-policy.json");
      fs.writeFileSync(policy, JSON.stringify(SEED_POLICY));
    });

    afterEach(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });

    function seed(gateway: object, dashboard: object) {
      const src = path.join(dir, "gateway.yaml");
      const dst = path.join(dir, "dashboard-home", "config.yaml");
      fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
      fs.writeFileSync(src, YAML.stringify({ ...SEED_GATEWAY_POLICY, ...gateway }));
      fs.writeFileSync(dst, YAML.stringify(dashboard), { mode: 0o600 });
      const result = spawnSync("python3", [SEEDER, policy, src, dst], {
        encoding: "utf8",
        timeout: 20000,
      });
      return {
        ...result,
        dashboard: YAML.parse(fs.readFileSync(dst, "utf8")) as Record<string, unknown>,
      };
    }

    // The image's dashboard-home starts from the 0.0.x inference.local route.
    const STALE_DASHBOARD = {
      model: {
        default: "nemotron",
        provider: "custom",
        base_url: "https://inference.local/v1",
        api_key: "sk-OPENSHELL-PROXY-REWRITE",
      },
      custom_providers: [
        {
          name: "custom",
          base_url: "https://inference.local/v1",
          api_key: "sk-OPENSHELL-PROXY-REWRITE",
        },
      ],
      _nemoclaw_upstream: { provider_key: "custom" },
      dashboard_local: { keep: true },
    };

    it("mirrors every named provider and drops the 0.0.x upstream", () => {
      const result = seed(NAMED_ROUTING, STALE_DASHBOARD);
      expect(result.status, result.stderr).toBe(0);
      expect(result.dashboard.model).toEqual(NAMED_ROUTING.model);
      expect(result.dashboard.providers).toEqual(NAMED_ROUTING.providers);
      expect(result.dashboard.custom_providers).toEqual([]);
      expect(result.dashboard).not.toHaveProperty("_nemoclaw_upstream");
      expect(result.dashboard.dashboard_local).toEqual({ keep: true });
    });

    it("refuses a raw credential and keeps the dashboard as it was", () => {
      const raw = structuredClone(NAMED_ROUTING);
      raw.providers[SECOND].api_key = "sk-live-raw-key";
      const result = seed(raw, STALE_DASHBOARD);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("invalid model routing");
      expect(result.stderr).not.toContain("sk-live-raw-key");
      expect(result.dashboard).toEqual(STALE_DASHBOARD);
    });

    it("refuses a selection that names no provider entry", () => {
      const result = seed(
        { ...NAMED_ROUTING, model: { provider: "custom:clawshell-gone" } },
        STALE_DASHBOARD,
      );
      expect(result.status).toBe(1);
      expect(result.dashboard).toEqual(STALE_DASHBOARD);
    });
  },
);

// ── patch-agent-home-state-symlink.py ───────────────────────────────────
// Hermes v0.21.3 derived the agent home from the resolved session DB path, so
// the api profile's state.db symlink moved SOUL.md and skills/ into the
// api-writable state/. The launcher's pin makes HERMES_HOME the home.
describe("patch-agent-home-state-symlink.py", () => {
  const PATCHER = path.join(AGENT, "patch-agent-home-state-symlink.py");
  const UNPATCHED = [
    "import os",
    "from pathlib import Path",
    "",
    "def _agent_home(agent):",
    "    try:",
    '        db_path = getattr(getattr(agent, "_session_db", None), "db_path", None)',
    "        return Path(db_path).parent if db_path else None",
    "    except Exception:",
    "        return None",
    "",
  ].join("\n");
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-home-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  function patch(source: string) {
    const target = path.join(dir, "system_prompt.py");
    fs.writeFileSync(target, source);
    const result = spawnSync("python3", ["-I", PATCHER, target], { encoding: "utf8" });
    return { result, target };
  }

  function home(target: string, dbPath: string, env: Record<string, string>) {
    const probe = [
      "import importlib.util, sys",
      "from types import SimpleNamespace",
      'spec = importlib.util.spec_from_file_location("sp", sys.argv[1])',
      "module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)",
      "agent = SimpleNamespace(_session_db=SimpleNamespace(db_path=sys.argv[2]))",
      "print(module._agent_home(agent))",
    ].join("\n");
    const clean = { ...process.env };
    delete clean.NEMOCLAW_HERMES_PIN_AGENT_HOME;
    return spawnSync("python3", ["-I", "-c", probe, target, dbPath], {
      encoding: "utf8",
      env: { ...clean, ...env },
    }).stdout.trim();
  }

  it("uses the pinned HERMES_HOME wherever the session DB path points", () => {
    const { result, target } = patch(UNPATCHED);
    expect(result.status, result.stderr).toBe(0);
    const api = path.join(dir, "profiles", "api");
    const pinned = { HERMES_HOME: api, NEMOCLAW_HERMES_PIN_AGENT_HOME: "1" };
    // The resolved admin symlink, and a path the api side redirected state.db to.
    expect(home(target, path.join(api, "state", "state.db"), pinned)).toBe(api);
    expect(home(target, path.join(api, "state", "a", "session.db"), pinned)).toBe(api);
    expect(home(target, path.join(dir, "elsewhere", "state.db"), pinned)).toBe(api);
  });

  it("keeps Hermes' answer without the launcher's pin", () => {
    const { target } = patch(UNPATCHED);
    const api = path.join(dir, "profiles", "api");
    expect(home(target, path.join(api, "state", "state.db"), { HERMES_HOME: api })).toBe(
      path.join(api, "state"),
    );
    expect(
      home(target, path.join(api, "state.db"), {
        HERMES_HOME: api,
        NEMOCLAW_HERMES_PIN_AGENT_HOME: "0",
      }),
    ).toBe(api);
  });

  it("is idempotent and fails closed on an unknown source shape", () => {
    const { target } = patch(UNPATCHED);
    const once = fs.readFileSync(target, "utf8");
    expect(spawnSync("python3", ["-I", PATCHER, target]).status).toBe(0);
    expect(fs.readFileSync(target, "utf8")).toBe(once);
    const changed = patch(
      UNPATCHED.replace("return Path(db_path).parent if db_path else None", "return None"),
    );
    expect(changed.result.status).not.toBe(0);
    expect(changed.result.stderr).toContain("source shape changed");
  });
});

// ── patch-tools-api-landlock.py (#82) ───────────────────────────────────
// The Debian Chromium wrapper reads /etc/chromium.d, which the API profile's
// Landlock launcher did not grant, so the browser tools failed when a sandbox
// administrator enabled them for the API profile. Only the tools image adds it.
describe.skipIf(process.platform === "win32")("patch-tools-api-landlock.py (#82)", () => {
  const PATCHER = path.join(AGENT, "patch-tools-api-landlock.py");
  const TOOLS_DOCKERFILE = path.join(AGENT, "Dockerfile.tools");
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "api-landlock-patch-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  function patchCopy(source: string, name = "hermes-api-landlock-exec.py") {
    const target = path.join(dir, name);
    fs.writeFileSync(target, source);
    fs.chmodSync(target, 0o444);
    const result = spawnSync("python3", ["-I", PATCHER, target], { encoding: "utf8" });
    return { result, target };
  }

  function pinned(name: string): string {
    const match = fs
      .readFileSync(PATCHER, "utf8")
      .match(new RegExp(`^${name} = "([0-9a-f]{64})"$`, "m"));
    expect(match, `${name} must be pinned`).not.toBeNull();
    return match![1];
  }

  it("pins the SHA-256 of the launcher the standard image copies", () => {
    expect(pinned("BASE_SHA256")).toBe(sha256(LAUNCHER));
  });

  it("adds only a read-only /etc/chromium.d grant and keeps the file mode", () => {
    const { result, target } = patchCopy(fs.readFileSync(LAUNCHER, "utf8"));
    expect(result.status, result.stderr).toBe(0);
    const fd = fs.openSync(target, "r");
    let patched: Buffer;
    try {
      expect(fs.fstatSync(fd).mode & 0o7777).toBe(0o444);
      patched = fs.readFileSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    expect(crypto.createHash("sha256").update(patched).digest("hex")).toBe(
      pinned("PATCHED_SHA256"),
    );
    expect(fs.readdirSync(dir)).toEqual(["hermes-api-landlock-exec.py"]);

    const before = fs.readFileSync(LAUNCHER, "utf8").split("\n");
    const after = patched.toString("utf8").split("\n");
    expect(after.filter((line) => !before.includes(line))).toEqual([
      "    # Hermes tools image (#82): Chromium's OpenShell flags.",
      '    "/etc/chromium.d",',
    ]);

    const rules = spawnSync(
      "python3",
      [
        "-c",
        `
import importlib.util, json, os, sys
spec = importlib.util.spec_from_file_location("fx_launcher", sys.argv[1])
launcher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(launcher)
rules = []
launcher._add_path_rule = lambda sys_add, ruleset, path, access, required: rules.append((path, access))
devnull = os.open(os.devnull, os.O_RDONLY)
launcher._libc.syscall = lambda nr, *args: launcher.REQUIRED_ABI if args and args[0] is None else (devnull if nr == launcher.SYS_LANDLOCK["x86_64"][0] else 0)
launcher._libc.prctl = lambda *args: 0
launcher._apply_landlock("x86_64", "/sandbox/.hermes-api/profiles/api")
print(json.dumps({"rules": rules, "ro": launcher.READ_ONLY}))
`,
        target,
      ],
      { encoding: "utf8", timeout: 20000 },
    );
    expect(rules.status, rules.stderr).toBe(0);
    const out = JSON.parse(rules.stdout) as { rules: [string, number][]; ro: number };
    const access = new Map(out.rules);
    expect(access.get("/etc/chromium.d")).toBe(out.ro);
    for (const forbidden of ["/etc", "/etc/nemoclaw", "/sandbox/.hermes"]) {
      expect(access.has(forbidden), forbidden).toBe(false);
    }
  });

  it("fails and leaves the file unchanged when the launcher is not the pinned one", () => {
    const changed = `${fs.readFileSync(LAUNCHER, "utf8")}# changed\n`;
    const { result, target } = patchCopy(changed);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("differs from the BASE_IMAGE launcher");
    expect(fs.readFileSync(target, "utf8")).toBe(changed);
    expect(fs.readdirSync(dir)).toEqual(["hermes-api-landlock-exec.py"]);

    const { target: patchedTarget } = patchCopy(fs.readFileSync(LAUNCHER, "utf8"), "patched.py");
    const once = fs.readFileSync(patchedTarget, "utf8");
    const again = spawnSync("python3", ["-I", PATCHER, patchedTarget], { encoding: "utf8" });
    expect(again.status).not.toBe(0);
    expect(fs.readFileSync(patchedTarget, "utf8")).toBe(once);
  });

  // source-shape-contract: security -- Only the tools image widens the API Landlock domain, and the build fails unless the patched launcher stays root-owned and read-only
  it("runs only in Dockerfile.tools, on the launcher the API runtime uses", () => {
    const tools = fs.readFileSync(TOOLS_DOCKERFILE, "utf8");
    expect(tools).toContain("agents/hermes-01x/patch-tools-api-landlock.py");
    expect(tools).toContain("launcher=/usr/local/lib/nemoclaw/hermes-api-landlock-exec.py");
    const patchAt = tools.indexOf(
      '/usr/bin/python3 -I /tmp/nemoclaw-tools/patch-tools-api-landlock.py "$launcher"',
    );
    expect(patchAt).toBeGreaterThan(0);
    const modeCheck = `test "$(stat -c '%U:%G %a' "$launcher")" = "root:root 444"`;
    expect(tools.lastIndexOf(modeCheck, patchAt)).toBeGreaterThan(0);
    expect(tools.indexOf(modeCheck, patchAt)).toBeGreaterThan(patchAt);

    const standard = fs.readFileSync(path.join(AGENT, "Dockerfile"), "utf8");
    expect(standard).not.toContain("patch-tools-api-landlock");
    expect(standard).toContain(
      "COPY agents/hermes-01x/api-landlock-exec.py /usr/local/lib/nemoclaw/hermes-api-landlock-exec.py",
    );
  });
});

// ── Hermes home permissions in the tools image (#90) ────────────────────
// Hermes' ensure_hermes_home() chmods HERMES_HOME and cron/ to 0700 unless it
// detects a container. A root build step that ran Hermes on /sandbox/.hermes
// without HERMES_CONTAINER=1 left cron/ 0700 gateway:sandbox, so the Hermes
// gateway, which runs as user sandbox, could not use cron.
describe("Hermes tools image keeps the base image's Hermes home permissions (#90)", () => {
  const TOOLS_DOCKERFILE = path.join(AGENT, "Dockerfile.tools");
  const CHECK_IMAGE = path.resolve(
    import.meta.dirname,
    "../tools/openclaw-tools-image/fixtures/check-image.sh",
  );
  const HERMES_HOME_RUN = "HERMES_HOME=/sandbox/.hermes";

  // source-shape-contract: security -- Hermes chmods its home and cron/ to 0700 outside a container, which locks the sandbox-run gateway out of cron
  it("sets HERMES_CONTAINER=1 on every line that sets HERMES_HOME=/sandbox/.hermes", () => {
    const tools = fs.readFileSync(TOOLS_DOCKERFILE, "utf8");
    const lines = tools.split("\n").filter((line) => line.includes(HERMES_HOME_RUN));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line, line.trim()).toContain("HERMES_CONTAINER=1");
  });

  // source-shape-contract: security -- The build must fail when the tools layer changes the owner or mode the base image gives cron/ and the other Hermes home directories
  it("checks cron/ and every Hermes home directory after the last Hermes process", () => {
    const tools = fs.readFileSync(TOOLS_DOCKERFILE, "utf8");
    const base = fs.readFileSync(path.join(AGENT, "Dockerfile"), "utf8");
    const baseCron = base.match(/check_metadata \/sandbox\/\.hermes\/cron '([^']+)'/);
    expect(baseCron, "base image cron/ metadata check").not.toBeNull();
    const lastHermes = tools.lastIndexOf(HERMES_HOME_RUN);
    const cronCheck = tools.lastIndexOf(
      `test "$(stat -c '%U:%G %a' /sandbox/.hermes/cron)" = "${baseCron![1]}"`,
    );
    const dirsCheck = tools.lastIndexOf(
      "diff -u /tmp/nemoclaw-tools/hermes-dirs.before /tmp/nemoclaw-tools/hermes-dirs.after",
    );
    expect(cronCheck).toBeGreaterThan(lastHermes);
    expect(dirsCheck).toBeGreaterThan(lastHermes);
    expect(tools.indexOf("hermes_dirs /tmp/nemoclaw-tools/hermes-dirs.before")).toBeLessThan(
      tools.indexOf(HERMES_HOME_RUN),
    );
  });

  describe("check-image.sh", () => {
    const BASE = "registry.example/hermes@sha256:" + "a".repeat(64);
    const TOOLS = "nemoclaw-hermes-tools:ci";
    const HERMES_DIRS = [
      "/sandbox/.hermes sandbox:sandbox 3770",
      "/sandbox/.hermes/cron gateway:sandbox 2770",
      "/sandbox/.hermes/sessions sandbox:sandbox 770",
    ];
    // Answers only the docker commands check-image.sh runs.
    const FAKE_DOCKER = `#!/usr/bin/env bash
set -euo pipefail
image_after_entrypoint() {
  while [ "$#" -gt 0 ]; do
    if [ "$1" = --entrypoint ]; then echo "$3"; return; fi
    shift
  done
}
case "$1" in
  buildx) echo '{"manifests":[{"platform":{"os":"linux","architecture":"amd64"}},{"platform":{"os":"linux","architecture":"arm64"}}]}' ;;
  pull) ;;
  image)
    if [ "$2" = inspect ] && [ "$3" = -f ]; then echo 100; else echo '[{"Config":{"User":"sandbox"}}]'; fi ;;
  run)
    image=$(image_after_entrypoint "$@")
    case "$*" in
      *"--entrypoint hermes"*) echo "Hermes Agent v0.21.3" ;;
      *"--entrypoint /usr/bin/find"*)
        if [ "$image" = "$FAKE_TOOLS" ] && [ -n "\${FAKE_TOOLS_HERMES_DIRS:-}" ]; then
          printf '%s\\n' "$FAKE_TOOLS_HERMES_DIRS"
        else
          printf '%s\\n' "$FAKE_BASE_HERMES_DIRS"
        fi ;;
      *"--entrypoint dpkg-query"*) printf 'bash\\t5.2\\n' ;;
      *) ;;
    esac ;;
  *) echo "unexpected docker command: $*" >&2; exit 64 ;;
esac
`;
    let dir: string;
    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), "check-image-"));
      fs.mkdirSync(path.join(dir, "bin"));
      fs.writeFileSync(path.join(dir, "bin", "docker"), FAKE_DOCKER, { mode: 0o755 });
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    function checkImage(toolsDirs?: string[]) {
      const env: Record<string, string | undefined> = {
        ...process.env,
        PATH: `${path.join(dir, "bin")}:${process.env.PATH}`,
        FAKE_TOOLS: TOOLS,
        FAKE_BASE_HERMES_DIRS: [...HERMES_DIRS].reverse().join("\n"),
        FAKE_TOOLS_HERMES_DIRS: toolsDirs?.join("\n"),
      };
      return spawnSync("bash", [CHECK_IMAGE, BASE, TOOLS, path.join(dir, "out"), "hermes"], {
        encoding: "utf8",
        env,
      });
    }

    it("passes when the tools image keeps every Hermes home directory", () => {
      const result = checkImage(HERMES_DIRS);
      expect(result.status, result.stderr).toBe(0);
      expect(fs.readFileSync(path.join(dir, "out", "tools-hermes-dirs.txt"), "utf8")).toBe(
        `${HERMES_DIRS.join("\n")}\n`,
      );
    });

    it("fails when the tools image makes cron/ 0700", () => {
      const result = checkImage(
        HERMES_DIRS.map((line) =>
          line.startsWith("/sandbox/.hermes/cron ")
            ? "/sandbox/.hermes/cron gateway:sandbox 700"
            : line,
        ),
      );
      expect(result.status).not.toBe(0);
      expect(result.stdout).toContain("+/sandbox/.hermes/cron gateway:sandbox 700");
      expect(result.stderr).toContain(
        "FAIL: tools layer changes directories under /sandbox/.hermes",
      );
    });

    it("fails when the tools image adds a directory under /sandbox/.hermes", () => {
      const result = checkImage([...HERMES_DIRS, "/sandbox/.hermes/backups root:root 755"]);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain(
        "FAIL: tools layer changes directories under /sandbox/.hermes",
      );
    });
  });
});
