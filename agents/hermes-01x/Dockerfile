# SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
# SPDX-License-Identifier: Apache-2.0
#
# Hermes sandbox image — Hermes Agent + NemoClaw plugin inside OpenShell
#
# Layers PR-specific code (plugin, config, startup script) on top of the
# pre-built Hermes base image. Mirrors the OpenClaw Dockerfile structure.

ARG BASE_IMAGE=ghcr.io/nvidia/nemoclaw/hermes-sandbox-base@sha256:57c091ab9b31c924eac0050e66c834c37df875154a254964302a31b119b50b96
ARG NEMOCLAW_CORPORATE_CA_B64=
ARG NEMOCLAW_MANAGED_IMAGE_CAPABILITY_UNION=0

# The reviewed npm graph is audited in CI; image assembly copies only its
# generated runtime artifacts and therefore needs neither npm nor network.
FROM scratch AS mcp-tool-discovery-runtime
COPY tools/mcp-tool-discovery-runtime/reviewed-runtime-bundle/mcp-tool-discovery/BUNDLED_PACKAGES.json tools/mcp-tool-discovery-runtime/reviewed-runtime-bundle/mcp-tool-discovery/THIRD_PARTY_LICENSES.txt /opt/mcp-tool-discovery-runtime/dist/
COPY tools/mcp-tool-discovery-runtime/reviewed-runtime-bundle/mcp-tool-discovery/mcp-tool-discovery.bundle /opt/mcp-tool-discovery-runtime/dist/mcp-tool-discovery.mjs

FROM scratch AS managed-startup-runtime-builder
COPY tools/mcp-tool-discovery-runtime/reviewed-runtime-bundle/managed-startup-image-runtime.bundle /out/managed-startup-image-runtime.cjs

# Compile the bootstrap boundary on the target platform. The output is a
# freestanding static ELF; only its reviewed, non-executable Bash body remains
# interpreted at runtime after the native boundary has scrubbed process control.
FROM node:22-trixie@sha256:a566dd560283ae5615c8bb86b58fa8a1b6f3c82b492473a061672416266625da AS managed-bootstrap-entrypoint-builder
ARG TARGETARCH
WORKDIR /opt/nemoclaw-managed-bootstrap-build
COPY scripts/managed-bootstrap-entrypoint.c ./
COPY scripts/managed-bootstrap-trampoline.sh ./
# hadolint ignore=DL4006
RUN set -eu; \
    target_arch="${TARGETARCH:-$(dpkg --print-architecture)}"; \
    case "$target_arch" in \
        amd64) expected_machine='Advanced Micro Devices X86-64' ;; \
        arm64) expected_machine='AArch64' ;; \
        *) echo "ERROR: unsupported managed bootstrap target architecture: $target_arch" >&2; exit 1 ;; \
    esac; \
    install -d -o root -g root -m 0755 /out/usr/local/bin /out/usr/local/lib/nemoclaw; \
    gcc \
        -std=c11 -O2 -Wall -Wextra -Werror \
        -DNEMOCLAW_MANAGED_BOOTSTRAP_FREESTANDING=1 \
        -ffreestanding -fno-asynchronous-unwind-tables -fno-builtin -fno-ident \
        -fno-pie -fno-stack-protector -fno-unwind-tables \
        -no-pie -nostdlib -static \
        -Wl,--build-id=none -Wl,-z,noexecstack \
        managed-bootstrap-entrypoint.c -o /tmp/nemoclaw-managed-bootstrap; \
    install -o root -g root -m 0755 \
        /tmp/nemoclaw-managed-bootstrap /out/usr/local/bin/nemoclaw-managed-bootstrap; \
    install -o root -g root -m 0444 \
        managed-bootstrap-trampoline.sh \
        /out/usr/local/lib/nemoclaw/managed-bootstrap-trampoline.sh; \
    binary=/out/usr/local/bin/nemoclaw-managed-bootstrap; \
    body=/out/usr/local/lib/nemoclaw/managed-bootstrap-trampoline.sh; \
    test -f "$binary" && test ! -L "$binary"; \
    test -f "$body" && test ! -L "$body"; \
    test "$(stat -c '%u:%g:%a' "$binary")" = '0:0:755'; \
    test "$(stat -c '%u:%g:%a' "$body")" = '0:0:444'; \
    /bin/bash -n "$body"; \
    test "$(readelf -hW "$binary" | sed -n 's/^[[:space:]]*Class:[[:space:]]*//p')" = 'ELF64'; \
    test "$(readelf -hW "$binary" | sed -n 's/^[[:space:]]*Type:[[:space:]]*//p')" = 'EXEC (Executable file)'; \
    test "$(readelf -hW "$binary" | sed -n 's/^[[:space:]]*Machine:[[:space:]]*//p')" = "$expected_machine"; \
    program_headers="$(readelf -lW "$binary")"; \
    case "$program_headers" in *INTERP*) echo 'ERROR: managed bootstrap ELF has an interpreter' >&2; exit 1 ;; esac; \
    readelf -dW "$binary" | grep -Fq 'There is no dynamic section'; \
    test -z "$(nm --undefined-only "$binary")"; \
    strings "$binary" | grep -Fq '/usr/local/bin/nemoclaw-managed-bootstrap'; \
    strings "$binary" | grep -Fq '/usr/local/lib/nemoclaw/managed-bootstrap-trampoline.sh'

FROM scratch AS hermes-npm-patch-payload

COPY scripts/lib/reviewed-npm-archive.mts /scripts/lib/reviewed-npm-archive.mts
COPY scripts/lib/bundled-npm-package.mts /scripts/lib/bundled-npm-package.mts
COPY scripts/lib/reviewed-npm-identity.mts /scripts/lib/reviewed-npm-identity.mts
COPY scripts/lib/reviewed-npm-audit.mts /scripts/lib/reviewed-npm-audit.mts
COPY scripts/patch-bundled-npm-brace-expansion.mts /scripts/patch-bundled-npm-brace-expansion.mts
COPY scripts/lib/patch-bundled-npm-ip-address.mts scripts/lib/patch-bundled-npm-http-cache-semantics.mts /scripts/lib/
COPY scripts/lib/patch-npm-archive-ingress.mts scripts/lib/npm-tar8-migration.mts scripts/lib/managed-tar8.mts scripts/lib/managed-archive.mts /scripts/lib/
COPY scripts/patch-bundled-npm-tar.mts /scripts/patch-bundled-npm-tar.mts
COPY ci/reviewed-npm-audit.json /ci/reviewed-npm-audit.json

FROM scratch AS hermes-agent-payload

# Portable builds reject RUN mounts. Reuse the existing payload layer for
# the shared inventory tooling instead of adding final-image COPY layers.
COPY scripts/security/standalone-security-package-inventory.mts /opt/nemoclaw-security/scripts/security/security-package-inventory.mts

COPY agents/hermes-01x/plugin/ /opt/nemoclaw-hermes-plugin/
COPY agents/hermes-01x/generate-config.ts /opt/nemoclaw-hermes-config/generate-config.ts
COPY agents/hermes-01x/config/ /opt/nemoclaw-hermes-config/config/
COPY agents/hermes-01x/image-build-probes.py /opt/nemoclaw-hermes-config/image-build-probes.py
COPY agents/hermes-01x/patch-gateway-runtime-metadata.py /opt/nemoclaw-hermes-config/patch-gateway-runtime-metadata.py
COPY agents/hermes-01x/patch-atomic-write-symlink-target.py /opt/nemoclaw-hermes-config/patch-atomic-write-symlink-target.py
COPY agents/hermes-01x/patch-agent-home-state-symlink.py /opt/nemoclaw-hermes-config/patch-agent-home-state-symlink.py
COPY agents/hermes-01x/patch-gateway-process-identity.py /opt/nemoclaw-hermes-config/patch-gateway-process-identity.py
COPY agents/hermes-01x/patch-cron-execution-runtime.py /opt/nemoclaw-hermes-config/patch-cron-execution-runtime.py
COPY agents/hermes-01x/patch-cron-restore-drain.py /opt/nemoclaw-hermes-config/patch-cron-restore-drain.py
COPY agents/hermes-01x/patch-neutral-platform-env-activation.py /opt/nemoclaw-hermes-config/patch-neutral-platform-env-activation.py
COPY agents/hermes-01x/host/managed-tool-gateway-matrix.json /opt/nemoclaw-hermes-config/managed-tool-gateway-matrix.json
COPY src/lib/hermes-managed-route.ts /src/lib/hermes-managed-route.ts
COPY src/lib/tool-disclosure.ts src/lib/inference-credential.ts /src/lib/
COPY src/lib/inference/native-provider/agent-config.ts src/lib/inference/native-provider/hosted.ts src/lib/inference/native-provider/contract.ts /src/lib/inference/native-provider/
COPY src/lib/inference/native-nvidia/contract.ts /src/lib/inference/native-nvidia/contract.ts
COPY src/lib/inference/native-local/agent-config.ts /src/lib/inference/native-local/
COPY src/lib/core/endpoint-url-safety.ts /src/lib/core/
COPY src/lib/messaging/ /src/lib/messaging/
COPY agents/hermes-01x/messaging-constraints.py /usr/local/libexec/nemoclaw-hermes-messaging-constraints.py
COPY scripts/lib/openclaw-npm-remediation.mts /scripts/lib/openclaw-npm-remediation.mts
COPY scripts/lib/verify-openclaw-official-plugin.mts /scripts/lib/verify-openclaw-official-plugin.mts

FROM scratch AS hermes-local-uploader-payload

COPY vendor/clawshell/sandbox-mcp-server/ /opt/nemoclaw-sandbox-mcp-server/

FROM scratch AS hermes-runtime-payload

COPY --from=mcp-tool-discovery-runtime /opt/mcp-tool-discovery-runtime/dist/ /usr/local/lib/nemoclaw/mcp-tool-discovery-runtime/
COPY nemoclaw-blueprint/ /opt/nemoclaw-blueprint/
COPY scripts/lib/sandbox-init.sh /usr/local/lib/nemoclaw/sandbox-init.sh
COPY scripts/lib/entrypoint-env-wrapper.sh /usr/local/lib/nemoclaw/entrypoint-env-wrapper.sh
COPY scripts/lib/gateway-supervisor.sh /usr/local/lib/nemoclaw/gateway-supervisor.sh
COPY scripts/lib/sandbox-rlimits.sh /usr/local/lib/nemoclaw/sandbox-rlimits.sh
COPY agents/hermes-01x/start.sh /usr/local/bin/nemoclaw-start
COPY scripts/managed-startup-hold.sh /usr/local/bin/nemoclaw-managed-startup-hold
COPY --from=managed-bootstrap-entrypoint-builder /out/usr/local/bin/nemoclaw-managed-bootstrap /usr/local/bin/nemoclaw-managed-bootstrap
COPY --from=managed-bootstrap-entrypoint-builder /out/usr/local/lib/nemoclaw/managed-bootstrap-trampoline.sh /usr/local/lib/nemoclaw/managed-bootstrap-trampoline.sh
COPY --from=managed-startup-runtime-builder /out/managed-startup-image-runtime.cjs /usr/local/lib/nemoclaw/managed-startup-image-runtime.cjs
COPY scripts/gateway-control.sh /usr/local/bin/nemoclaw-gateway-control
COPY scripts/managed-gateway-control.py /usr/local/lib/nemoclaw/managed-gateway-control.py
COPY agents/hermes-01x/validate-env-secret-boundary.py /usr/local/lib/nemoclaw/validate-hermes-env-secret-boundary.py
COPY agents/hermes-01x/patch-session-list-preview.py /usr/local/lib/nemoclaw/patch-hermes-session-list-preview.py
COPY agents/hermes-01x/patch-hermes-sqlite-temp-store.py /usr/local/lib/nemoclaw/patch-hermes-sqlite-temp-store.py
COPY agents/hermes-01x/patch-mcp-http-proxy.py /usr/local/lib/nemoclaw/patch-hermes-mcp-http-proxy.py
COPY agents/hermes-01x/patch-discord-recovery-permissions.py /usr/local/lib/nemoclaw/patch-hermes-discord-recovery-permissions.py
COPY agents/hermes-01x/patch-profile-policy-defaults.py /usr/local/lib/nemoclaw/patch-hermes-profile-policy-defaults.py
COPY agents/hermes-01x/managed_policy.py /usr/local/lib/nemoclaw/managed_policy.py
COPY agents/hermes-01x/patch-langfuse-credentials.mts /usr/local/lib/nemoclaw/patch-hermes-langfuse-credentials.mts
COPY agents/hermes-01x/seed-dashboard-config.py /usr/local/lib/nemoclaw/seed-hermes-dashboard-config.py
COPY agents/hermes-01x/runtime-config-guard.py /usr/local/lib/nemoclaw/hermes-runtime-config-guard.py
COPY agents/hermes-01x/api-runtime.sh /usr/local/bin/nemoclaw-api-runtime
COPY agents/hermes-01x/api-prefix-proxy.py /usr/local/lib/nemoclaw/hermes-api-prefix-proxy.py
COPY agents/hermes-01x/api-landlock-exec.py /usr/local/lib/nemoclaw/hermes-api-landlock-exec.py
COPY agents/hermes-01x/api-profile.py /usr/local/lib/nemoclaw/hermes-api-profile.py
COPY agents/hermes-01x/finalize-tirith-marker.py /usr/local/lib/nemoclaw/finalize-tirith-marker.py
COPY agents/hermes-01x/build-mcp-digest.py /usr/local/lib/nemoclaw/build-hermes-mcp-digest.py
COPY agents/hermes-01x/mcp-config-transaction.py /usr/local/lib/nemoclaw/hermes-mcp-config-transaction.py
COPY agents/hermes-01x/cron-restore-control.py /usr/local/lib/nemoclaw/hermes-cron-restore-control.py
COPY src/lib/actions/sandbox/openshell-child-visible-credentials.v0.1.7.json /usr/local/lib/nemoclaw/openshell-child-visible-credentials.v0.1.7.json
COPY scripts/state-dir-guard.py /usr/local/lib/nemoclaw/state-dir-guard.py
COPY agents/hermes-01x/state-lock-plan.json /usr/local/share/nemoclaw/state-lock-plan.json
COPY nemoclaw-blueprint/scripts/*.js /usr/local/lib/nemoclaw/preloads/

FROM scratch AS hermes-wrapper-payload

COPY agents/hermes-01x/hermes-wrapper.py /usr/local/lib/nemoclaw/hermes-wrapper.py
COPY agents/hermes-01x/validate-cli-adapter.py /usr/local/lib/nemoclaw/validate-hermes-cli-adapter.py
COPY agents/hermes-01x/hermes-cli-adapter-v1.json /usr/local/share/nemoclaw/hermes-cli-adapter-v1.json


# Fetch the exact managed Teams capability wheels outside RUN instructions so
# both the standard build and the protected --network none rebuild install the
# reviewed union from immutable inputs rather than a reusable networked layer.
FROM scratch AS hermes-managed-teams-common-wheels

# Teams requires settings support that is absent from the Hermes base lockfile.
ADD --chmod=0444 --checksum=sha256:fe2cea3413b9530d10f3a5875adffb17ada5c1e1bab0b2885546d7310415207c https://files.pythonhosted.org/packages/83/d6/887a1ff844e64aa823fb4905978d882a633cfe295c32eacad582b78a7d8b/pydantic_settings-2.11.0-py3-none-any.whl /pydantic_settings-2.11.0-py3-none-any.whl

ADD --chmod=0444 --checksum=sha256:db16f714ec658b592929c6386a29792e90bb73840732f8ae65a198cda1fea96c https://files.pythonhosted.org/packages/3a/d4/3c4205258642035d160c09f598a302260776dcb6d5bdf659eea7c6066d5e/microsoft_teams_apps-2.0.13.4-py3-none-any.whl /microsoft_teams_apps-2.0.13.4-py3-none-any.whl
ADD --chmod=0444 --checksum=sha256:0072ffe68863a4c62818a4e631a186f092a4f09dfda74d1d4713415bac5d202d https://files.pythonhosted.org/packages/f4/09/8efc1f9a7ee3ef87d2f394b39355d884e76f35d9871a72530d2a8deab325/microsoft_teams_api-2.0.15-py3-none-any.whl /microsoft_teams_api-2.0.15-py3-none-any.whl
ADD --chmod=0444 --checksum=sha256:e2b0257d9b8782830df61eb6aa993a1ddc0349daddd845739da45d2a29a0c44b https://files.pythonhosted.org/packages/7d/b8/c4e5df0f6797363ff8a431bcee1a51a7d8b6fe2e5d4cac21a6bd58e9f50f/microsoft_teams_cards-2.0.15-py3-none-any.whl /microsoft_teams_cards-2.0.15-py3-none-any.whl
ADD --chmod=0444 --checksum=sha256:c61057695b9f1a97de9b6f54f0c66206903f56c22427b0bca31e0fc34da49311 https://files.pythonhosted.org/packages/8d/91/01e6aeddd78639c74489c24785f2cec0f842ba16f3b594db202386bd721d/microsoft_teams_common-2.0.15-py3-none-any.whl /microsoft_teams_common-2.0.15-py3-none-any.whl
ADD --chmod=0444 --checksum=sha256:dd17e95a7c71bce75e8108113438ba7c4a086b3bcad4f57a8c09b7af3d753c2d https://files.pythonhosted.org/packages/94/b0/d807279f4b55d16d1f120d5ac4344c6e39b56732e2a224d40bded7fd67ad/msal-1.37.0-py3-none-any.whl /msal-1.37.0-py3-none-any.whl

FROM hermes-managed-teams-common-wheels AS hermes-managed-teams-amd64-wheels

ADD --chmod=0444 --checksum=sha256:10e481880b307a6a438c1cc7b0a1fa8754247239ef5a2e8fe82bd8a1e76e7682 https://files.pythonhosted.org/packages/68/20/fc1812f20ec75af2d4b5e391e93f15621af3102da46142e26177eb506b32/dependency_injector-4.49.1-cp310-abi3-manylinux1_x86_64.manylinux_2_28_x86_64.manylinux_2_5_x86_64.whl /dependency_injector-4.49.1-cp310-abi3-manylinux1_x86_64.manylinux_2_28_x86_64.manylinux_2_5_x86_64.whl

FROM hermes-managed-teams-common-wheels AS hermes-managed-teams-arm64-wheels

ADD --chmod=0444 --checksum=sha256:e05da5bc73a3e026f962a223672002934c0f415064b6e2c3db0b255e46c7b521 https://files.pythonhosted.org/packages/32/ab/b1e1826aacc37d07ba0101230de7b5cbbb5ac6364b78ca3957f0a90d6a51/dependency_injector-4.49.1-cp310-abi3-manylinux2014_aarch64.manylinux_2_17_aarch64.manylinux_2_28_aarch64.whl /dependency_injector-4.49.1-cp310-abi3-manylinux2014_aarch64.manylinux_2_17_aarch64.manylinux_2_28_aarch64.whl

FROM scratch AS hermes-managed-teams-0-wheels

# hadolint ignore=DL3006
FROM hermes-managed-teams-${TARGETARCH}-wheels AS hermes-managed-teams-1-wheels

# Select the empty stage for ordinary custom-plan builds so their dependency
# graph never resolves the managed-image-only PyPI wheel sources above.
# hadolint ignore=DL3006
FROM hermes-managed-teams-${NEMOCLAW_MANAGED_IMAGE_CAPABILITY_UNION}-wheels AS hermes-managed-teams-wheels

# hadolint ignore=DL3006
FROM ${BASE_IMAGE}

# Base64-encoded host corporate-proxy CA bundle (#6210). Empty by default. When
# onboard detects an operator-supplied corporate CA on the host it bakes it
# here; the RUN below decodes it to a root-owned file that the entrypoint
# appends to the OpenShell trust bundle at runtime. The CA is a public
# certificate, not a secret, so baking it into an image layer is acceptable.
ARG NEMOCLAW_CORPORATE_CA_B64

# Decode the host corporate-proxy CA (#6210) to a root-owned, read-only file
# when onboard baked one in. No-op when NEMOCLAW_CORPORATE_CA_B64 is empty. The
# ARG is expanded by the shell (not interpolated into source), and its value is
# base64 sanitized host-side, so this is not an injection vector. Must run as
# root, before the USER sandbox drop below.
# hadolint ignore=DL3059,DL4006
RUN if [ -n "${NEMOCLAW_CORPORATE_CA_B64}" ]; then \
      command -v base64 >/dev/null 2>&1 || { echo "[nemoclaw] base64 is required to decode NEMOCLAW_CORPORATE_CA_B64 but is not installed in the build image" >&2; exit 1; }; \
      command -v openssl >/dev/null 2>&1 || { echo "[nemoclaw] openssl is required to validate NEMOCLAW_CORPORATE_CA_B64 but is not installed in the build image (#6210)" >&2; exit 1; }; \
      command -v update-ca-certificates >/dev/null 2>&1 || { echo "[nemoclaw] update-ca-certificates is required to anchor NEMOCLAW_CORPORATE_CA_B64 for the OpenShell proxy" >&2; exit 1; }; \
      case "${NEMOCLAW_CORPORATE_CA_B64}" in *[!A-Za-z0-9+/=]*) echo "[nemoclaw] NEMOCLAW_CORPORATE_CA_B64 is not valid base64; expected a single-line base64-encoded PEM (#6210)" >&2; exit 1 ;; esac; \
      mkdir -p /usr/local/share/nemoclaw /usr/local/share/ca-certificates \
      && { printf '%s' "${NEMOCLAW_CORPORATE_CA_B64}" | base64 --decode > /tmp/nemoclaw-corporate-ca.decoded 2>/dev/null \
           || { echo "[nemoclaw] NEMOCLAW_CORPORATE_CA_B64 is not valid base64; expected a single-line base64-encoded PEM (#6210)" >&2; exit 1; }; } \
      && awk '/-----BEGIN CERTIFICATE-----/{f=1} f{print} /-----END CERTIFICATE-----/{f=0}' /tmp/nemoclaw-corporate-ca.decoded > /usr/local/share/nemoclaw/corporate-ca.pem \
      && rm -f /tmp/nemoclaw-corporate-ca.decoded \
      && { grep -qF -- "-----BEGIN CERTIFICATE-----" /usr/local/share/nemoclaw/corporate-ca.pem || { echo "[nemoclaw] NEMOCLAW_CORPORATE_CA_B64 did not decode to a bundle of valid X.509 certificates (#6210)" >&2; exit 1; }; } \
      && { openssl crl2pkcs7 -nocrl -certfile /usr/local/share/nemoclaw/corporate-ca.pem >/dev/null 2>&1 || { echo "[nemoclaw] NEMOCLAW_CORPORATE_CA_B64 did not decode to a bundle of valid X.509 certificates (#6210)" >&2; exit 1; }; } \
      && node -e 'const fs = require("node:fs"); const { X509Certificate } = require("node:crypto"); const pemPath = process.argv[1]; const anchorDir = process.argv[2]; const pem = fs.readFileSync(pemPath, "utf8"); const blocks = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g); if (!blocks?.length) process.exit(1); fs.writeFileSync(pemPath, blocks.map((block) => block.trim()).join("\n") + "\n"); blocks.forEach((block, index) => { if (!new X509Certificate(block).ca) process.exit(1); const name = anchorDir + "/nemoclaw-corporate-ca-" + String(index + 1).padStart(2, "0") + ".crt"; fs.writeFileSync(name, block.trim() + "\n"); });' /usr/local/share/nemoclaw/corporate-ca.pem /usr/local/share/ca-certificates \
      && chown root:root /usr/local/share/nemoclaw/corporate-ca.pem /usr/local/share/ca-certificates/nemoclaw-corporate-ca-*.crt \
      && chmod 0444 /usr/local/share/nemoclaw/corporate-ca.pem /usr/local/share/ca-certificates/nemoclaw-corporate-ca-*.crt \
      && update-ca-certificates \
      && echo "[nemoclaw] baked host corporate-proxy CA into image trust (#6210)"; \
    fi

# Use the decoded CA for Node.js package operations in this final stage. Node.js
# ignores the path when no CA was baked. At runtime, nemoclaw-start replaces it
# with the merged OpenShell and corporate bundle.
ENV NODE_EXTRA_CA_CERTS=/usr/local/share/nemoclaw/corporate-ca.pem

# Cross-stage root copies are accepted by Docker's legacy builder and create
# one final-image layer while preserving metadata on existing parent paths.
# The source is a dedicated scratch payload stage with reviewed destination paths.
# hadolint ignore=DL3067
COPY --from=hermes-npm-patch-payload / /

# The final Hermes image owns the shipped dependency boundary independently of
# base freshness. Reassert the idempotent npm-private node-tar fix here. When
# onboarding supplied a corporate CA, use it for the registry-backed download.
# Each step below runs in its own subshell, so an export stays in that step.
# hadolint ignore=DL3059,SC2031
RUN ( if [ -f /usr/local/share/nemoclaw/corporate-ca.pem ]; then \
      export CURL_CA_BUNDLE=/usr/local/share/nemoclaw/corporate-ca.pem; \
    fi; \
    node --experimental-strip-types /scripts/patch-bundled-npm-tar.mts \
      --npm-root /usr/local/lib/node_modules/npm ) \
    # Reassert the npm-private brace-expansion fix for the exact final filesystem.
    # When onboarding supplied a corporate CA, use it for the registry-backed
    # download.
    && ( if [ -f /usr/local/share/nemoclaw/corporate-ca.pem ]; then \
      export CURL_CA_BUNDLE=/usr/local/share/nemoclaw/corporate-ca.pem; \
    fi; \
    node --experimental-strip-types /scripts/patch-bundled-npm-brace-expansion.mts \
      --npm-root /usr/local/lib/node_modules/npm ) \
    # Reassert the npm-private ip-address fix for the exact final filesystem. When
    # onboarding supplied a corporate CA, use it for the registry-backed download.
    && ( if [ -f /usr/local/share/nemoclaw/corporate-ca.pem ]; then \
      export CURL_CA_BUNDLE=/usr/local/share/nemoclaw/corporate-ca.pem; \
    fi; \
    node --experimental-strip-types /scripts/lib/patch-bundled-npm-ip-address.mts \
      --npm-root /usr/local/lib/node_modules/npm ) \
    # Reassert the npm-private http-cache-semantics fix (CVE-2026-93750) the same way.
    && ( if [ -f /usr/local/share/nemoclaw/corporate-ca.pem ]; then \
      export CURL_CA_BUNDLE=/usr/local/share/nemoclaw/corporate-ca.pem; \
    fi; \
    node --experimental-strip-types /scripts/lib/patch-bundled-npm-http-cache-semantics.mts \
      --npm-root /usr/local/lib/node_modules/npm ) \
    # Keep the final image contract explicit even when the published base image
    # changes independently of this Dockerfile.
    && ( set -eu; \
    hermes_path="$(command -v hermes 2>/dev/null || true)"; \
    if [ "$hermes_path" != "/usr/local/bin/hermes" ]; then \
        echo "ERROR: expected hermes at /usr/local/bin/hermes, got ${hermes_path:-missing}" >&2; \
        exit 1; \
    fi; \
    test -x /usr/local/bin/hermes; \
    /usr/local/bin/hermes --version ) \
    # Managed MCP requires the packaged Hermes client surface. A published base can
    # carry the expected Hermes version while still having been built without the
    # optional `mcp` dependency group, in which case Hermes silently disables both
    # MCP discovery and Streamable HTTP support. This is a build-time import guard;
    # the live MCP E2E proves authenticated HTTPS execution through OpenShell.
    && ( /opt/hermes/.venv/bin/python -c \
    'import mcp; from tools import mcp_tool; assert getattr(mcp_tool, "_MCP_AVAILABLE", False), "Hermes MCP client runtime is unavailable"; assert mcp_tool._ensure_mcp_sdk(), "Hermes MCP SDK failed to load"; assert getattr(mcp_tool, "_MCP_HTTP_AVAILABLE", False), "Hermes MCP Streamable HTTP runtime is unavailable"' ) \
    && ( chmod -R a+rX /opt/hermes/.venv \
    && test -r /opt/hermes/.venv/pyvenv.cfg \
    && su -s /bin/sh sandbox -c '/opt/hermes/.venv/bin/python3 -c "import urllib.request"' ) \
    # Published base images can lag Dockerfile.base while local feature branches
    # still layer this final image on top. Invalid state: the selected base has
    # Hermes source under /opt/hermes but lacks hermes_cli/web_dist. Prebuild the
    # dashboard bundle here too so `hermes dashboard` never tries to run npm from
    # the sandbox user account. Remove this fallback after all supported base image
    # tags are built from Dockerfile.base with HERMES_WEB_DIST prepopulated.
    && ( set -eu; \
    hermes_web_dist=/opt/hermes/hermes_cli/web_dist; \
    hermes_web_dir=/opt/hermes/web; \
    if [ ! -d "$hermes_web_dist" ]; then \
        if [ ! -f "$hermes_web_dir/package.json" ]; then \
            echo "ERROR: Hermes dashboard source missing at $hermes_web_dir" >&2; \
            exit 1; \
        fi; \
        if [ -f "$hermes_web_dir/package-lock.json" ]; then \
            npm ci --prefix "$hermes_web_dir" --prefer-offline --no-audit --no-fund; \
            npm run build --prefix "$hermes_web_dir"; \
            rm -rf "$hermes_web_dir/node_modules"; \
        elif grep -q '"web"' /opt/hermes/package-lock.json; then \
            npm ci --prefix /opt/hermes --prefer-offline --no-audit --no-fund; \
            npm run build --prefix /opt/hermes --workspace web; \
            npm ci --omit=dev --workspaces=false --prefix /opt/hermes \
                --prefer-offline --no-audit --no-fund; \
        else \
            echo "ERROR: Hermes dashboard at $hermes_web_dir is not covered by a pinned lockfile" >&2; \
            exit 1; \
        fi; \
    fi; \
    rm -rf /root/.npm /root/.cache/electron /root/.cache/node-gyp /root/.cache/uv; \
    test -d "$hermes_web_dist" )

ENV HERMES_WEB_DIST="/opt/hermes/hermes_cli/web_dist"

# Harden: remove unnecessary build tools and network probes. build-essential
# comes from the base image for npm/node-gyp builds; the final image does not
# compile anything, so strip the installed compiler packages and fail closed if
# command shims survive.
RUN set -eu; \
    dpkg-query -W -f='${Package}\n' >/tmp/hermes-runtime-packages.txt; \
    grep -E '^(build-essential|make|gcc|g\+\+|cpp|gcc-[0-9]+|g\+\+-[0-9]+|cpp-[0-9]+|[[:alnum:]_-]+-linux-gnu-(gcc|g\+\+|cpp)(-[0-9]+)?|netcat-openbsd|netcat-traditional|ncat)$' /tmp/hermes-runtime-packages.txt >/tmp/hermes-runtime-tool-packages.txt || true; \
    if [ -s /tmp/hermes-runtime-tool-packages.txt ]; then xargs -r apt-get purge -y </tmp/hermes-runtime-tool-packages.txt; fi; \
    rm -f /tmp/hermes-runtime-packages.txt /tmp/hermes-runtime-tool-packages.txt; \
    apt-get autoremove --purge -y; \
    rm -rf /var/lib/apt/lists/*; \
    if command -v gcc >/dev/null 2>&1; then echo "ERROR: gcc survived runtime purge" >&2; exit 1; fi; \
    if command -v g++ >/dev/null 2>&1; then echo "ERROR: g++ survived runtime purge" >&2; exit 1; fi; \
    if command -v make >/dev/null 2>&1; then echo "ERROR: make survived runtime purge" >&2; exit 1; fi

# Hermes' WeChat adapter (gateway/platforms/weixin.py:_make_ssl_connector)
# builds aiohttp with ssl.create_default_context(cafile=certifi.where()),
# bypassing SSL_CERT_FILE. Symlink certifi's bundle at SSL_CERT_FILE so
# weixin TLS trusts the OpenShell L7 proxy CA. Done at image build (as
# root, which has write perms on the venv) because at runtime root doesn't
# see SSL_CERT_FILE and the gateway user can't write the venv.
# The target doesn't need to exist at build time — OpenShell mounts it at
# sandbox start; the forward-referencing symlink resolves then. OpenShell 0.1.x
# mounts its supervisor CA under /run/openshell-supervisor-ca/material (the
# 0.0.x /etc/openshell-tls path no longer exists, derekhsu/NemoClaw#52).
ARG SSL_CERT_FILE=/run/openshell-supervisor-ca/material/ca-bundle.crt
# hadolint ignore=DL3059
RUN _hermes_certifi=$(/opt/hermes/.venv/bin/python -c 'import certifi; print(certifi.where())') \
    && ln -sf "$SSL_CERT_FILE" "$_hermes_certifi"

# Hermes v2026.4.13+ auto-detects HTTPS_PROXY and skips fallback-IP
# transport when a proxy is present. OpenShell handles REST credential
# placeholder rewriting, hostname-based policy enforcement, and native
# WebSocket credential rewrite at the egress boundary.
ENV HERMES_TELEGRAM_DISABLE_FALLBACK_IPS=1
ENV HERMES_TUI_DIR="/opt/hermes/ui-tui"

# The source is a dedicated scratch payload stage with reviewed destination paths.
# hadolint ignore=DL3067
COPY --from=hermes-agent-payload / /

# The local file uploader is a fixed, fork-managed stdio MCP server. Its
# lockfile is part of the image input, and `uv sync` occurs only during image
# assembly; sandbox startup never installs or resolves Python packages.
# The source is a dedicated scratch payload stage with reviewed destination paths.
# hadolint ignore=DL3067
COPY --from=hermes-local-uploader-payload / /
# Pinned hashes for the checks in the RUN below. That RUN combines several
# steps, each in its own subshell, to keep the image under Docker's 125-layer
# limit (#70).
ARG NEMOCLAW_HERMES_IMAGE_BUILD_PROBES_SHA256=faa483360ddb70d1cfd04d821a59bd4b78bf2cc1989b7940052d6d6f7e5ec2d2
# uv needs the temporary project directory; the installed environment has a fixed path.
# hadolint ignore=DL3003,DL4006
RUN ( cd /opt/nemoclaw-sandbox-mcp-server \
    && UV_PROJECT_ENVIRONMENT=/sandbox/.venvs/sandbox-mcp-server uv sync \
        --python /usr/bin/python3.13 --no-managed-python \
        --frozen --no-dev --no-editable --no-cache \
    && test -x /sandbox/.venvs/sandbox-mcp-server/bin/sandbox-mcp-server \
    && /sandbox/.venvs/sandbox-mcp-server/bin/python -I -c 'from sandbox_mcp_server.server import create_server; assert create_server().name == "sandbox-file-uploader"' \
    && chown -R root:root /sandbox/.venvs/sandbox-mcp-server \
    && chmod -R go-w /sandbox/.venvs/sandbox-mcp-server \
    && chmod -R a+rX /sandbox/.venvs/sandbox-mcp-server \
    && unsafe="$(find -L /sandbox/.venvs/sandbox-mcp-server \( ! -user root -o -perm /022 \) -print -quit)" \
    && test -z "$unsafe" \
    && rm -rf /opt/nemoclaw-sandbox-mcp-server ) \
    # Ensure the NemoClaw plugin for Hermes is readable.
    && ( chmod -R a+rX /opt/nemoclaw-hermes-plugin/ ) \
    # Keep the config generator and its source dependencies root-owned and
    # read-only.
    && ( find /opt/nemoclaw-hermes-config -type d -exec chmod 755 {} + \
    && find /opt/nemoclaw-hermes-config -type f -exec chmod 444 {} + \
    && chmod 444 /src/lib/hermes-managed-route.ts /src/lib/tool-disclosure.ts \
    && chmod 444 /scripts/lib/reviewed-npm-archive.mts /scripts/lib/openclaw-npm-remediation.mts \
        /scripts/lib/bundled-npm-package.mts /scripts/lib/reviewed-npm-identity.mts \
        /scripts/lib/reviewed-npm-audit.mts /scripts/lib/patch-npm-archive-ingress.mts \
        /scripts/lib/npm-tar8-migration.mts /scripts/lib/managed-tar8.mts \
        /scripts/lib/managed-archive.mts /ci/reviewed-npm-audit.json \
        /scripts/patch-bundled-npm-brace-expansion.mts /scripts/lib/patch-bundled-npm-ip-address.mts \
        /scripts/patch-bundled-npm-tar.mts \
    && chmod -R a+rX /src/lib/messaging ) \
    && ( printf '%s  %s\n' \
        "$NEMOCLAW_HERMES_IMAGE_BUILD_PROBES_SHA256" /opt/nemoclaw-hermes-config/image-build-probes.py \
    | sha256sum -c - \
    || { echo "ERROR: image-build-probes.py hash mismatch (update NEMOCLAW_HERMES_IMAGE_BUILD_PROBES_SHA256)" >&2; exit 1; } )

# The source is a dedicated scratch payload stage with reviewed destination paths.
# hadolint ignore=DL3067
COPY --from=hermes-runtime-payload / /

# Pinned hashes for the checks in the RUN below. That RUN combines several
# steps, each in its own subshell, to keep the image under Docker's 125-layer
# limit (#70).
ARG NEMOCLAW_HERMES_CRON_RESTORE_DRAIN_PATCHER_SHA256=f6aca4c13fc428bfec6d20cc0978be52a07181a0d54993a999438ad82f62012b
ARG NEMOCLAW_HERMES_DRAIN_CONTROL_SOURCE_SHA256=b32f17d09a17a7614eabce8a09ea5a80502d4526e68eae32c1dc9cde14e4ccae
ARG NEMOCLAW_HERMES_GATEWAY_RUN_SOURCE_SHA256=ab619aa0dc193c6d8741f3cabc9a028c2fb7459c22262c69597b0e872091bde5
ARG NEMOCLAW_HERMES_GATEWAY_SHUTDOWN_SOURCE_SHA256=421b6e004ddb4058a54b43cfa9333267daf51516966d4d76af254fa68472912f
ARG NEMOCLAW_HERMES_DRAIN_CONTROL_PATCHED_SHA256=6fa22ae281b1f0965750e1ad3da581c6d6e8bec3654b45c65826a2237bfbf24c
ARG NEMOCLAW_HERMES_GATEWAY_RUN_DRAIN_PATCHED_SHA256=ce885a525ba6fb3a9b0bbbf24cb5f44b245d78b22c418d605a83445288381762
ARG NEMOCLAW_HERMES_GATEWAY_SHUTDOWN_DRAIN_PATCHED_SHA256=657f6015e771f6fbbb331fea23f2734f8091f590f17cc6baa79934d062491a73
ARG NEMOCLAW_HERMES_GATEWAY_RUNTIME_METADATA_PATCHER_SHA256=dd33ebcc8839923d7d671c4f53a5927a1af553a94a56da0cc7c1e538a07c16b6
ARG NEMOCLAW_HERMES_ATOMIC_WRITE_PATCHER_SHA256=4fb382b79319c6c254cf0a7c4dd406a9704d72d3c76efabe526cc57db7ad74f6
ARG NEMOCLAW_HERMES_AGENT_HOME_PATCHER_SHA256=9167d27670db8eb8bb55d1df9a89f3d238a3e34b8ffa9fa752b780975fac750e
ARG NEMOCLAW_HERMES_SYSTEM_PROMPT_SOURCE_SHA256=20a6b326816fc6924ed0b5f4407281b38b9254f7b43465acff10fae09be3114f
ARG NEMOCLAW_HERMES_SYSTEM_PROMPT_PATCHED_SHA256=eb347caf5313d130edfa2cfddab065232ba3b62828921b950a07cc6024110811
ARG NEMOCLAW_HERMES_GATEWAY_PROCESS_IDENTITY_PATCHER_SHA256=cbbd33cf5f2e059d13eaad4fdc5a70bef51cc4af53b3d921a894d3b6ec8f0bd6
ARG NEMOCLAW_HERMES_CRON_RUNTIME_PATCHER_SHA256=9ee6883a373711f5bafd4159c8642bd59af1e098a63ff57062856b808f88ab06
ARG NEMOCLAW_HERMES_CRON_EXECUTIONS_SOURCE_SHA256=1c7af4651cece5cdd8995464ba5d18c88a3b9c23cfceed757626b73c01e06535
ARG NEMOCLAW_HERMES_CRON_INCIDENTS_SOURCE_SHA256=5f614becfe4dac5a468988bc643724caf89c6a9bb978b2dd6c5590049b24a0d1
ARG NEMOCLAW_HERMES_BACKUP_SOURCE_SHA256=1a48cbde16552268d796bcf22fdaa8231c924c76a4af24f9f391bf12ca1b37c0
ARG NEMOCLAW_HERMES_SESSION_LIST_PREVIEW_PATCHER_SHA256=33356131b81d46e80c96d30d3af2af9a9b38769dcdd80042c7d898a5c6d7d027
ARG NEMOCLAW_HERMES_SQLITE_TEMP_STORE_PATCHER_SHA256=2241b277afb589320277ffeac49a44466de3a0850c3770831c2586ed9cdf80aa
ARG NEMOCLAW_HERMES_MCP_HTTP_PROXY_PATCHER_SHA256=732e369940d4a23c5886615d7d3ebb13b045f5fe4a95c59dc431930dbc359acf
ARG NEMOCLAW_HERMES_DISCORD_RECOVERY_PATCHER_SHA256=5e47a50da6290a2cc4604904aa70192c2b5f59c1e66af4f154ab452bc0e23899
ARG NEMOCLAW_HERMES_LANGFUSE_PATCHER_SHA256=d7ac91deba6bbad325455a65beac6733ad1a8daa4724263815f2126963d91e43
ARG NEMOCLAW_HERMES_WRAPPER_SHA256=72384518a3d6368c25c505cad52e1279a87becdb390c083143a0a637fb509336
ARG NEMOCLAW_HERMES_CLI_ADAPTER_SHA256=ba40826f79f72ba1e3cbc2582931e2df3baf07c1abce73256ba468a6384b960c
ARG NEMOCLAW_HERMES_CLI_ADAPTER_VALIDATOR_SHA256=db4046e79e513eab67b069a8eda20167b8b65529cf26842531d2ad673c670330
ARG NEMOCLAW_HERMES_PROFILE_LAYOUT_TOOL_SHA256=7b0739a2cc7ab952b6038db7572411842a86978aea896423eef0a45fc03b4b2e
ARG NEMOCLAW_HERMES_API_LANDLOCK_EXEC_SHA256=def8e5059b48b8c71716ac05293c87ac97f57161233fc1f4c92c2dbf4df5af30
ARG NEMOCLAW_HERMES_VALIDATOR_SHA256=edd0426d9765cf25bd0c90c9666aeae194f4c162caeec5cb2c6e4a18ca6edb18
ARG NEMOCLAW_HERMES_TIRITH_FINALIZER_SHA256=a1e6b1c53ab297569abb87c29d15c294d729e46005bfd022136b4c447a791819
ARG NEMOCLAW_HERMES_CRON_RESTORE_CONTROLLER_SHA256=e8593cf1580bffa4663e91c079ba0ce31c3d26391f5b1718872701138ce250b0
# Keep the root-owned managed-startup handoff in this image-only layer. The
# following permissions block is replayed on the host by regression tests.
# hadolint ignore=DL4006
RUN ( discovery_contract="$(node /usr/local/lib/nemoclaw/mcp-tool-discovery-runtime/mcp-tool-discovery.mjs)" \
    && node -e 'const expected={protocol:2,ok:false,count:0,tools:[],truncated:false,detail:"tool discovery received invalid runtime arguments",failedStage:"preflight",failureClass:"precondition"}; const actual=JSON.parse(process.argv[1]); const canonical=(value)=>JSON.stringify(Object.entries(value).sort(([left],[right])=>left<right?-1:1)); if (canonical(actual)!==canonical(expected)) process.exit(1);' "$discovery_contract" \
    && discovery_unsafe="$(find -L /usr/local/lib/nemoclaw/mcp-tool-discovery-runtime \( ! -user root -o -perm /022 \) -print -quit)" \
    && test -z "$discovery_unsafe" \
    && test -f /usr/local/lib/nemoclaw/managed-startup-image-runtime.cjs \
    && test ! -L /usr/local/lib/nemoclaw/managed-startup-image-runtime.cjs \
    && chown root:root /usr/local/lib/nemoclaw/managed-startup-image-runtime.cjs \
    && chmod 0444 /usr/local/lib/nemoclaw/managed-startup-image-runtime.cjs \
    && test "$(stat -c '%u:%g:%a' /usr/local/lib/nemoclaw/managed-startup-image-runtime.cjs)" = '0:0:444' \
    && test -f /usr/local/bin/nemoclaw-managed-bootstrap \
    && test ! -L /usr/local/bin/nemoclaw-managed-bootstrap \
    && test "$(stat -c '%u:%g:%a' /usr/local/bin/nemoclaw-managed-bootstrap)" = '0:0:755' \
    && test -f /usr/local/lib/nemoclaw/managed-bootstrap-trampoline.sh \
    && test ! -L /usr/local/lib/nemoclaw/managed-bootstrap-trampoline.sh \
    && test "$(stat -c '%u:%g:%a' /usr/local/lib/nemoclaw/managed-bootstrap-trampoline.sh)" = '0:0:444' \
    && install -d -o root -g root -m 0755 /run/nemoclaw ) \
    # Ensure sandbox user can read blueprint files copied as root
    && ( chmod -R a+rX /opt/nemoclaw-blueprint/ ) \
    # Apply runtime modes to the startup script and secret-boundary validator. The
    # validator is the single source of truth used by start.sh at cold start and by
    # its root-owned PID 1 lifecycle handler, so `recover` enforces the same boundary
    # as startup.
    # Dockerfile.base is the source of truth for rlimit hooks. This Hermes replay
    # only repairs stale bases predating the v0.0.69 base layer, which may lack the
    # profile hook, bashrc hook, or root-owned helper mode. Remove it once the
    # minimum supported Hermes sandbox base tag guarantees those artifacts and
    # test/sandbox-rlimit-hooks.test.ts covers that base.
    && ( chmod 755 /usr/local/bin/nemoclaw-start /usr/local/bin/nemoclaw-managed-startup-hold /usr/local/bin/nemoclaw-managed-bootstrap /usr/local/lib/nemoclaw/sandbox-init.sh /usr/local/lib/nemoclaw/validate-hermes-env-secret-boundary.py /usr/local/lib/nemoclaw/patch-hermes-session-list-preview.py /usr/local/lib/nemoclaw/patch-hermes-sqlite-temp-store.py /usr/local/lib/nemoclaw/patch-hermes-discord-recovery-permissions.py /usr/local/lib/nemoclaw/patch-hermes-profile-policy-defaults.py /usr/local/lib/nemoclaw/seed-hermes-dashboard-config.py /usr/local/lib/nemoclaw/hermes-runtime-config-guard.py /usr/local/lib/nemoclaw/finalize-tirith-marker.py /usr/local/lib/nemoclaw/hermes-mcp-config-transaction.py \
    && chown root:root /usr/local/bin/nemoclaw-api-runtime /usr/local/bin/nemoclaw-gateway-control /usr/local/lib/nemoclaw/gateway-supervisor.sh /usr/local/lib/nemoclaw/state-dir-guard.py /usr/local/share/nemoclaw/state-lock-plan.json /usr/local/lib/nemoclaw/managed-gateway-control.py /usr/local/lib/nemoclaw/build-hermes-mcp-digest.py /usr/local/lib/nemoclaw/hermes-cron-restore-control.py /usr/local/lib/nemoclaw/openshell-child-visible-credentials.v0.1.7.json /usr/local/lib/nemoclaw/hermes-api-prefix-proxy.py \
    && chmod 700 /usr/local/bin/nemoclaw-gateway-control /usr/local/lib/nemoclaw/hermes-cron-restore-control.py \
    && chmod 755 /usr/local/bin/nemoclaw-api-runtime \
    && chmod 500 /usr/local/lib/nemoclaw/state-dir-guard.py /usr/local/lib/nemoclaw/managed-gateway-control.py \
    && chmod 444 /usr/local/lib/nemoclaw/entrypoint-env-wrapper.sh /usr/local/share/nemoclaw/state-lock-plan.json /usr/local/lib/nemoclaw/gateway-supervisor.sh /usr/local/lib/nemoclaw/build-hermes-mcp-digest.py /usr/local/lib/nemoclaw/managed_policy.py /usr/local/lib/nemoclaw/hermes-api-prefix-proxy.py \
    && chmod 444 /usr/local/lib/nemoclaw/patch-hermes-langfuse-credentials.mts \
    && chmod 444 /usr/local/lib/nemoclaw/openshell-child-visible-credentials.v0.1.7.json \
    && if [ -d /usr/local/lib/nemoclaw/preloads ]; then \
        chown -R 0:0 /usr/local/lib/nemoclaw/preloads \
        && find /usr/local/lib/nemoclaw/preloads -type f -exec chmod 444 {} + \
        && find /usr/local/lib/nemoclaw/preloads -type d -exec chmod 755 {} + \
        ; \
    fi \
    && chmod 444 /usr/local/lib/nemoclaw/sandbox-rlimits.sh \
    && mkdir -p /etc/profile.d \
    && printf '%s\n' \
        '# NemoClaw sandbox resource limits — see sandbox-rlimits.sh (#2173)' \
        '[ -f /usr/local/lib/nemoclaw/sandbox-rlimits.sh ] && . /usr/local/lib/nemoclaw/sandbox-rlimits.sh && harden_resource_limits --quiet && verify_resource_limits --quiet || true' \
        > /etc/profile.d/nemoclaw-rlimits.sh \
    && chmod 444 /etc/profile.d/nemoclaw-rlimits.sh \
    && (chmod 644 /etc/bash.bashrc 2>/dev/null || true) \
    && { printf '%s\n' \
          '# NemoClaw sandbox resource limits — see sandbox-rlimits.sh (#2173)' \
          '[ -f /usr/local/lib/nemoclaw/sandbox-rlimits.sh ] && . /usr/local/lib/nemoclaw/sandbox-rlimits.sh && harden_resource_limits --quiet && verify_resource_limits --quiet || true' \
          ''; \
        if [ -f /etc/bash.bashrc ]; then \
          grep -Ev 'NemoClaw sandbox resource limits|sandbox-rlimits[.]sh' /etc/bash.bashrc || true; \
        fi; \
      } > /etc/bash.bashrc.new \
    && mv /etc/bash.bashrc.new /etc/bash.bashrc \
    && chmod 444 /etc/bash.bashrc ) \
    # Build-time assertion: fail immediately if the validator was not installed or
    # made executable. Catches COPY path drift or a silent chmod failure.
    && ( test -x /usr/local/lib/nemoclaw/validate-hermes-env-secret-boundary.py \
    || { echo "ERROR: validate-hermes-env-secret-boundary.py missing or not executable" >&2; exit 1; } ) \
    # Hermes v0.21.3's operator drain is scoped to one container epoch. NemoClaw's
    # rebuild drain must instead survive gateway and container restarts until the
    # restored scripts and cron jobs are revalidated. Patch the exact pinned drain
    # predicate to compose an independent root-owned marker, and hydrate that
    # predicate during GatewayRunner construction so startup cannot dispatch before
    # the asynchronous watcher gets its first tick. v0.21.3 moved external drain
    # entry into the shutdown mixin, so that module is bound and patched too.
    && ( printf '%s  %s\n' \
        "$NEMOCLAW_HERMES_CRON_RESTORE_DRAIN_PATCHER_SHA256" /opt/nemoclaw-hermes-config/patch-cron-restore-drain.py \
        "$NEMOCLAW_HERMES_DRAIN_CONTROL_SOURCE_SHA256" /opt/hermes/gateway/drain_control.py \
        "$NEMOCLAW_HERMES_GATEWAY_RUN_SOURCE_SHA256" /opt/hermes/gateway/run.py \
        "$NEMOCLAW_HERMES_GATEWAY_SHUTDOWN_SOURCE_SHA256" /opt/hermes/gateway/run_shutdown.py \
    | sha256sum -c - \
    || { echo "ERROR: Hermes cron restore drain source identity mismatch" >&2; exit 1; } ) \
    && ( /usr/bin/python3 -I \
        /opt/nemoclaw-hermes-config/patch-cron-restore-drain.py \
        --drain-control /opt/hermes/gateway/drain_control.py \
        --gateway-run /opt/hermes/gateway/run.py \
        --gateway-shutdown /opt/hermes/gateway/run_shutdown.py \
    && printf '%s  %s\n' \
        "$NEMOCLAW_HERMES_DRAIN_CONTROL_PATCHED_SHA256" /opt/hermes/gateway/drain_control.py \
        "$NEMOCLAW_HERMES_GATEWAY_RUN_DRAIN_PATCHED_SHA256" /opt/hermes/gateway/run.py \
        "$NEMOCLAW_HERMES_GATEWAY_SHUTDOWN_DRAIN_PATCHED_SHA256" /opt/hermes/gateway/run_shutdown.py \
    | sha256sum -c - ) \
    # Hermes v0.21.3 writes gateway lifecycle metadata directly below HERMES_HOME.
    # Shields-up deliberately makes that config root root-owned and non-writable,
    # so managed stop/start recovery cannot remove the old PID file and exits with
    # a false PID race. Keep config/hash locks intact and relocate only Hermes's
    # central PID/lock/status path helpers to the existing writable runtime
    # directory while preserving Hermes's process-scoped home selection. Direct
    # upstream --replace/stop and named-profile consumers remain the documented
    # inherited residual; this probe does not claim a complete upstream relocation.
    && ( printf '%s  %s\n' \
        "$NEMOCLAW_HERMES_GATEWAY_RUNTIME_METADATA_PATCHER_SHA256" /opt/nemoclaw-hermes-config/patch-gateway-runtime-metadata.py \
    | sha256sum -c - \
    || { echo "ERROR: patch-gateway-runtime-metadata.py hash mismatch (update NEMOCLAW_HERMES_GATEWAY_RUNTIME_METADATA_PATCHER_SHA256)" >&2; exit 1; } ) \
    && ( /usr/bin/python3 -I \
        /opt/nemoclaw-hermes-config/patch-gateway-runtime-metadata.py \
        /opt/hermes/gateway/status.py \
    && HERMES_HOME="$(mktemp -d)" /opt/hermes/.venv/bin/python -I \
        /opt/nemoclaw-hermes-config/image-build-probes.py gateway-runtime-metadata ) \
    # OpenShell 0.1.x api profile (#52): HERMES_HOME is read-only under Landlock and
    # top-level state files are symlinks into state/. Create atomic-write temp
    # files beside the symlink target so the write stays inside the state tree.
    && ( printf '%s  %s\n' \
        "$NEMOCLAW_HERMES_ATOMIC_WRITE_PATCHER_SHA256" /opt/nemoclaw-hermes-config/patch-atomic-write-symlink-target.py \
    | sha256sum -c - \
    || { echo "ERROR: patch-atomic-write-symlink-target.py hash mismatch (update NEMOCLAW_HERMES_ATOMIC_WRITE_PATCHER_SHA256)" >&2; exit 1; } ) \
    && ( /usr/bin/python3 -I \
        /opt/nemoclaw-hermes-config/patch-atomic-write-symlink-target.py /opt/hermes/utils.py \
    && probe="$(mktemp -d)" \
    && mkdir "$probe/home" "$probe/home/state" \
    && ln -s state/probe.json "$probe/home/probe.json" \
    && chmod 555 "$probe/home" \
    && /opt/hermes/.venv/bin/python -I -c 'import sys; sys.path.insert(0, "/opt/hermes"); from utils import atomic_json_write; atomic_json_write(sys.argv[1], {"ok": 1})' "$probe/home/probe.json" \
    && test -L "$probe/home/probe.json" \
    && grep -q '"ok": 1' "$probe/home/state/probe.json" \
    && chmod 755 "$probe/home" && rm -rf "$probe" ) \
    # OpenShell 0.1.x api profile (#52): state.db is a symlink into state/, and
    # Hermes derives the agent home from the resolved session DB path, so SOUL.md,
    # the skills index and context files were read from the api-writable state
    # tree. Keep the HERMES_HOME that owns the symlinked state.db.
    && ( printf '%s  %s\n' \
        "$NEMOCLAW_HERMES_AGENT_HOME_PATCHER_SHA256" /opt/nemoclaw-hermes-config/patch-agent-home-state-symlink.py \
        "$NEMOCLAW_HERMES_SYSTEM_PROMPT_SOURCE_SHA256" /opt/hermes/agent/system_prompt.py \
    | sha256sum -c - \
    || { echo "ERROR: Hermes agent home patch identity mismatch (update NEMOCLAW_HERMES_AGENT_HOME_PATCHER_SHA256 / NEMOCLAW_HERMES_SYSTEM_PROMPT_*_SHA256)" >&2; exit 1; } ) \
    && ( /usr/bin/python3 -I \
        /opt/nemoclaw-hermes-config/patch-agent-home-state-symlink.py /opt/hermes/agent/system_prompt.py \
    && printf '%s  %s\n' "$NEMOCLAW_HERMES_SYSTEM_PROMPT_PATCHED_SHA256" /opt/hermes/agent/system_prompt.py \
    | sha256sum -c - \
    && HERMES_HOME="$(mktemp -d)" /opt/hermes/.venv/bin/python -I \
        /opt/nemoclaw-hermes-config/image-build-probes.py agent-home-state-symlink ) \
    # NemoClaw installs its wrapper as `hermes` and moves the real entrypoint to
    # `hermes.real`, so every managed gateway command line carries that basename.
    # Hermes only accepts `hermes`/`hermes.exe` as the entry token, which defeats
    # both the PID-file liveness re-check and the process-table fallback, so
    # `hermes status` reports a running foreground gateway as stopped (#7804).
    && ( printf '%s  %s\n' \
        "$NEMOCLAW_HERMES_GATEWAY_PROCESS_IDENTITY_PATCHER_SHA256" /opt/nemoclaw-hermes-config/patch-gateway-process-identity.py \
    | sha256sum -c - \
    || { echo "ERROR: patch-gateway-process-identity.py hash mismatch (update NEMOCLAW_HERMES_GATEWAY_PROCESS_IDENTITY_PATCHER_SHA256)" >&2; exit 1; } ) \
    && ( /usr/bin/python3 -I \
        /opt/nemoclaw-hermes-config/patch-gateway-process-identity.py \
        /opt/hermes/gateway/status.py \
    && /opt/hermes/.venv/bin/python -I \
        /opt/nemoclaw-hermes-config/image-build-probes.py gateway-process-identity ) \
    # Hermes v0.21.3 creates its writable cron execution-history database below
    # the high-risk directory that contains cron job definitions. When Shields up
    # is active, NemoClaw seals that directory, so a managed gateway restart cannot
    # reopen the ledger. Relocate
    # only this audit database to the existing cross-UID runtime boundary, and keep
    # Hermes' quick snapshot inventory aligned. Full source hashes plus exact-shape
    # patching force a fresh review when either pinned upstream module changes.
    && ( printf '%s  %s\n' \
        "$NEMOCLAW_HERMES_CRON_RUNTIME_PATCHER_SHA256" /opt/nemoclaw-hermes-config/patch-cron-execution-runtime.py \
        "$NEMOCLAW_HERMES_CRON_EXECUTIONS_SOURCE_SHA256" /opt/hermes/cron/executions.py \
        "$NEMOCLAW_HERMES_CRON_INCIDENTS_SOURCE_SHA256" /opt/hermes/cron/incidents.py \
        "$NEMOCLAW_HERMES_BACKUP_SOURCE_SHA256" /opt/hermes/hermes_cli/backup.py \
    | sha256sum -c - \
    || { echo "ERROR: Hermes cron execution runtime source identity mismatch" >&2; exit 1; } ) \
    && ( /usr/bin/python3 -I \
        /opt/nemoclaw-hermes-config/patch-cron-execution-runtime.py \
        --executions /opt/hermes/cron/executions.py \
        --incidents /opt/hermes/cron/incidents.py \
        --backup /opt/hermes/hermes_cli/backup.py ) \
    && ( set -eu; \
    probe_home="$(mktemp -d)"; \
    trap 'rm -rf "$probe_home"' EXIT; \
    HERMES_HOME="$probe_home" /opt/hermes/.venv/bin/python -I \
        /opt/nemoclaw-hermes-config/image-build-probes.py cron-runtime-source ) \
    # Hermes v0.21.3 computes `sessions list` preview from the first user message,
    # while #5254's user-facing expectation is that the existing row reflects the
    # latest resumed/continued one-shot turn. Its workspace-aware titled table also
    # hides the preview behind an automatic seed title. Patch both pinned source
    # shapes and prove the SessionDB list contract at build time so a Hermes update
    # cannot silently drift.
    && ( printf '%s  %s\n' \
        "$NEMOCLAW_HERMES_SESSION_LIST_PREVIEW_PATCHER_SHA256" /usr/local/lib/nemoclaw/patch-hermes-session-list-preview.py \
    | sha256sum -c - \
    || { echo "ERROR: patch-hermes-session-list-preview.py hash mismatch (update NEMOCLAW_HERMES_SESSION_LIST_PREVIEW_PATCHER_SHA256)" >&2; exit 1; } ) \
    && ( /usr/bin/python3 -I /usr/local/lib/nemoclaw/patch-hermes-session-list-preview.py \
    && test "$(grep -Fhc 'ORDER BY m.timestamp DESC, m.id DESC LIMIT 1' /opt/hermes/hermes_state_common.py /opt/hermes/hermes_state_sessions.py /opt/hermes/hermes_state_telegram.py | awk '{ total += $1 } END { print total }')" -eq 4 \
    && grep -Fq 'if s.get("title_source") in ("derived", "llm")' /opt/hermes/hermes_cli/sessions_cmd.py \
    && HERMES_HOME="$(mktemp -d)" /opt/hermes/.venv/bin/python -I \
        /opt/nemoclaw-hermes-config/image-build-probes.py session-preview ) \
    # Hermes v0.21.3 SessionDB does not set PRAGMA temp_store=MEMORY, so SQLite
    # falls back to file-based temp storage for FK constraint processing (for
    # example, the ON DELETE CASCADE on session_model_usage -> sessions). The
    # OpenShell sandbox execution context used by
    # `nemohermes <sandbox> sessions delete <id>` restricts the temp-file creation
    # syscalls that SQLite's FK engine relies on, causing every
    # `DELETE FROM sessions` with FK enforcement to raise
    # `sqlite3.OperationalError: unable to open database file` (#8301). Inserting
    # PRAGMA temp_store=MEMORY before PRAGMA foreign_keys=ON ensures FK processing
    # uses in-memory storage. Docker execution permits the file-based storage path.
    && ( printf '%s  %s\n' \
        "$NEMOCLAW_HERMES_SQLITE_TEMP_STORE_PATCHER_SHA256" /usr/local/lib/nemoclaw/patch-hermes-sqlite-temp-store.py \
    | sha256sum -c - \
    || { echo "ERROR: patch-hermes-sqlite-temp-store.py hash mismatch (update NEMOCLAW_HERMES_SQLITE_TEMP_STORE_PATCHER_SHA256)" >&2; exit 1; } ) \
    && ( /usr/bin/python3 -I /usr/local/lib/nemoclaw/patch-hermes-sqlite-temp-store.py \
    && grep -q 'PRAGMA temp_store=MEMORY' /opt/hermes/hermes_state.py \
    && HERMES_HOME="$(mktemp -d)" /opt/hermes/.venv/bin/python -I \
        /opt/nemoclaw-hermes-config/image-build-probes.py session-delete ) \
    # Hermes v0.21.3 passes a custom transport= to its Streamable HTTP and SSE MCP
    # clients, which makes httpx ignore HTTP(S)_PROXY/NO_PROXY. OpenShell sandboxes
    # have no DNS and egress only through the proxy, so every remote MCP server
    # failed with "Temporary failure in name resolution" (#53). Pass the
    # environment proxy to the inner transport. Remove when upstream keeps it.
    && ( printf '%s  %s\n' \
        "$NEMOCLAW_HERMES_MCP_HTTP_PROXY_PATCHER_SHA256" /usr/local/lib/nemoclaw/patch-hermes-mcp-http-proxy.py \
    | sha256sum -c - \
    || { echo "ERROR: patch-hermes-mcp-http-proxy.py hash mismatch (update NEMOCLAW_HERMES_MCP_HTTP_PROXY_PATCHER_SHA256)" >&2; exit 1; } ) \
    && ( /usr/bin/python3 -I /usr/local/lib/nemoclaw/patch-hermes-mcp-http-proxy.py \
    && /opt/hermes/.venv/bin/python -I /opt/nemoclaw-hermes-config/image-build-probes.py mcp-http-proxy ) \
    # Hermes v0.21.3 forces the gateway-created Discord recovery ledger to 0600,
    # which prevents sandbox-owned online backup and makes a sandbox-restored
    # database unwritable by the gateway. The final layout uses a gateway:sandbox
    # setgid parent, and this exact-source patch retains group write on the ledger.
    # Remove it when upstream supports an equivalent cross-identity mode contract.
    && ( printf '%s  %s\n' \
        "$NEMOCLAW_HERMES_DISCORD_RECOVERY_PATCHER_SHA256" /usr/local/lib/nemoclaw/patch-hermes-discord-recovery-permissions.py \
    | sha256sum -c - \
    || { echo "ERROR: patch-hermes-discord-recovery-permissions.py hash mismatch (update NEMOCLAW_HERMES_DISCORD_RECOVERY_PATCHER_SHA256)" >&2; exit 1; } ) \
    && ( /usr/bin/python3 -I /usr/local/lib/nemoclaw/patch-hermes-discord-recovery-permissions.py \
        /opt/hermes/plugins/platforms/discord/recovery.py \
    && /usr/bin/python3 -I /opt/nemoclaw-hermes-config/image-build-probes.py \
        discord-recovery-source ) \
    # Hermes v0.21.3's bundled Langfuse plugin rejects OpenShell resolver
    # placeholders before the SDK can construct its Basic-auth headers. Accept only
    # the exact public/secret placeholder bound to the matching standard Langfuse
    # key; raw keys keep Hermes' upstream pk-lf-/sk-lf- validation. The patcher
    # fails closed when the pinned upstream source shape changes.
    && ( printf '%s  %s\n' \
        "$NEMOCLAW_HERMES_LANGFUSE_PATCHER_SHA256" /usr/local/lib/nemoclaw/patch-hermes-langfuse-credentials.mts \
    | sha256sum -c - \
    || { echo "ERROR: patch-hermes-langfuse-credentials.mts hash mismatch (update NEMOCLAW_HERMES_LANGFUSE_PATCHER_SHA256)" >&2; exit 1; } ) \
    && ( node --experimental-strip-types \
        /usr/local/lib/nemoclaw/patch-hermes-langfuse-credentials.mts \
        /opt/hermes/plugins/observability/langfuse/__init__.py \
    && /opt/hermes/.venv/bin/python -I \
        /opt/nemoclaw-hermes-config/image-build-probes.py langfuse-credentials ) \
    # Cryptographic integrity gate for the security-critical entrypoints: the
    # wrapper, its CLI adapter, the runtime env validator, the descriptor-safe
    # Tirith marker finalizer, and cron restore control. Cron restore control is the
    # rebuild-time gate that keeps Hermes cron dispatch disabled until the restored
    # jobs and scripts are validated. Any content change must be accompanied by an
    # updated hash below; otherwise the build fails. This blocks
    # silent supply-chain tampering of the build context (an attacker rewriting a
    # file has to also rewrite the Dockerfile-committed hash, which reviewers gate).
    # Regenerate with `sha256sum agents/hermes-01x/{hermes-wrapper.py,hermes-cli-adapter-v1.json,validate-cli-adapter.py,validate-env-secret-boundary.py,finalize-tirith-marker.py,cron-restore-control.py}`.
    && ( printf '%s  %s\n' \
        "$NEMOCLAW_HERMES_PROFILE_LAYOUT_TOOL_SHA256" /usr/local/lib/nemoclaw/hermes-api-profile.py \
    | sha256sum -c - \
    || { echo "ERROR: hermes-api-profile.py hash mismatch (update NEMOCLAW_HERMES_PROFILE_LAYOUT_TOOL_SHA256)" >&2; exit 1; } \
    && chown root:root /usr/local/lib/nemoclaw/hermes-api-profile.py \
    && chmod 444 /usr/local/lib/nemoclaw/hermes-api-profile.py ) \
    && ( printf '%s  %s\n' \
        "$NEMOCLAW_HERMES_API_LANDLOCK_EXEC_SHA256" /usr/local/lib/nemoclaw/hermes-api-landlock-exec.py \
    | sha256sum -c - \
    || { echo "ERROR: hermes-api-landlock-exec.py hash mismatch (update NEMOCLAW_HERMES_API_LANDLOCK_EXEC_SHA256)" >&2; exit 1; } \
    && chown root:root /usr/local/lib/nemoclaw/hermes-api-landlock-exec.py \
    && chmod 444 /usr/local/lib/nemoclaw/hermes-api-landlock-exec.py ) \
    && ( printf '%s  %s\n' \
        "$NEMOCLAW_HERMES_VALIDATOR_SHA256" /usr/local/lib/nemoclaw/validate-hermes-env-secret-boundary.py \
    | sha256sum -c - \
    || { echo "ERROR: validate-hermes-env-secret-boundary.py hash mismatch (update NEMOCLAW_HERMES_VALIDATOR_SHA256)" >&2; exit 1; } ) \
    && ( printf '%s  %s\n' \
        "$NEMOCLAW_HERMES_TIRITH_FINALIZER_SHA256" /usr/local/lib/nemoclaw/finalize-tirith-marker.py \
    | sha256sum -c - \
    || { echo "ERROR: finalize-tirith-marker.py hash mismatch (update NEMOCLAW_HERMES_TIRITH_FINALIZER_SHA256)" >&2; exit 1; } ) \
    && ( printf '%s  %s\n' \
        "$NEMOCLAW_HERMES_CRON_RESTORE_CONTROLLER_SHA256" /usr/local/lib/nemoclaw/hermes-cron-restore-control.py \
    | sha256sum -c - \
    || { echo "ERROR: hermes-cron-restore-control.py hash mismatch (update NEMOCLAW_HERMES_CRON_RESTORE_CONTROLLER_SHA256)" >&2; exit 1; } )

# Wrap the hermes CLI so the runtime env secret boundary is enforced for
# `hermes gateway` no matter how it is invoked. The entrypoint guard alone left
# a direct `docker exec ... hermes gateway run` able to start the gateway with
# raw secret-shaped env vars (#4975). Relocate the real binary and install the
# wrapper in its place; the wrapper reuses the same validator and execs the real
# binary for every non-gateway subcommand. Re-assert --version through the
# wrapper so a broken relocation fails the build.
#
# The wrapper's shebang pins `/usr/bin/python3 -I` (isolated mode); fail the
# build if that absolute path is missing or non-executable so a base-image
# upgrade that drops it cannot ship a wrapper that ENOEXECs at runtime.
# The source is a dedicated scratch payload stage with reviewed destination paths.
# hadolint ignore=DL3067
COPY --from=hermes-wrapper-payload / /

# hadolint ignore=DL4006
RUN ( test -x /usr/bin/python3 \
    || { echo "ERROR: /usr/bin/python3 missing or not executable; hermes-wrapper shebang would ENOEXEC" >&2; exit 1; } ) \
    && ( hermes_version_output="$(/usr/local/bin/hermes --version)" \
    && hermes_semver="$(printf '%s\n' "$hermes_version_output" | sed -n 's/.*v\([0-9][0-9]*[.][0-9][0-9]*[.][0-9][0-9]*\).*/\1/p; s/^\([0-9][0-9]*[.][0-9][0-9]*[.][0-9][0-9]*\)$/\1/p' | head -1)" \
    && if [ -z "$hermes_semver" ]; then \
        echo "ERROR: could not parse Hermes semver from: $hermes_version_output" >&2; \
        exit 1; \
    fi \
    && if [ "$hermes_semver" != "0.21.3" ] \
        && { grep -q '"resumed_oneshot"' /usr/local/share/nemoclaw/hermes-cli-adapter-v1.json \
          || grep -q 'EXPECTED_OCCURRENCES' /usr/local/lib/nemoclaw/patch-hermes-session-list-preview.py; }; then \
        echo "ERROR: installed Hermes ${hermes_semver} but Hermes v0.21.3 compatibility workarounds are still installed; re-review #5254 workaround removal before upgrading Hermes" >&2; \
        exit 1; \
    fi ) \
    && ( printf '%s  %s\n' \
        "$NEMOCLAW_HERMES_WRAPPER_SHA256" /usr/local/lib/nemoclaw/hermes-wrapper.py \
        "$NEMOCLAW_HERMES_CLI_ADAPTER_SHA256" /usr/local/share/nemoclaw/hermes-cli-adapter-v1.json \
        "$NEMOCLAW_HERMES_CLI_ADAPTER_VALIDATOR_SHA256" /usr/local/lib/nemoclaw/validate-hermes-cli-adapter.py \
    | sha256sum -c - \
    || { echo "ERROR: Hermes CLI adapter integrity mismatch" >&2; exit 1; } ) \
    # Validate the versioned adapter against Hermes' parser metadata and session-name
    # coalescer source before the real binary moves behind the wrapper. The wrapper
    # reads the installed coalescer source at runtime. Help probes remain runtime
    # evidence for the top-level and chat surfaces.
    && ( /opt/hermes/.venv/bin/python -I \
        /usr/local/lib/nemoclaw/validate-hermes-cli-adapter.py \
        --contract /usr/local/share/nemoclaw/hermes-cli-adapter-v1.json \
        --hermes /usr/local/bin/hermes ) \
    && ( mv /usr/local/bin/hermes /usr/local/bin/hermes.real \
    && install -m 0755 /usr/local/lib/nemoclaw/hermes-wrapper.py /usr/local/bin/hermes \
    && chmod 755 /usr/local/lib/nemoclaw/validate-hermes-cli-adapter.py \
    && chmod 444 /usr/local/share/nemoclaw/hermes-cli-adapter-v1.json \
    && chmod 755 /usr/local/bin/hermes.real \
    && /usr/local/bin/hermes --version )

# Build args for config that varies per deployment.
ARG NEMOCLAW_MODEL=nvidia/nemotron-3-super-120b-a12b
# Non-secret managed inference route identifier ("inference" for proxied
# providers, or a provider family such as "openai"). Never a credential.
ARG NEMOCLAW_INFERENCE_PROVIDER_ID=custom
# User-selected upstream provider name (nvidia-prod, hermes-provider, ...).
# Distinct from NEMOCLAW_INFERENCE_PROVIDER_ID, which carries the managed route
# identifier ("inference" for proxied providers) needed at routing/runtime.
ARG NEMOCLAW_UPSTREAM_PROVIDER=custom
ARG NEMOCLAW_INFERENCE_BASE_URL=https://inference.local/v1
ARG NEMOCLAW_INFERENCE_API=openai-completions
ARG NEMOCLAW_TOOL_DISCLOSURE=progressive
# CHAT_UI_URL is a legacy name shared with the OpenClaw build arg. For
# Hermes this URL points at the browser dashboard. The OpenAI-compatible
# API remains exposed separately on port 8642.
ARG CHAT_UI_URL=http://127.0.0.1:18789
ARG NEMOCLAW_MESSAGING_PLAN_B64=
# Release-image mode preinstalls every reviewed optional dependency while
# keeping the generated Hermes platform configuration disabled by default.
ARG NEMOCLAW_MANAGED_IMAGE_CAPABILITY_UNION=0
ARG NEMOCLAW_MANAGED_IMAGE_RUNTIME_USER=root
ARG NEMOCLAW_WEB_SEARCH_ENABLED=0
ARG NEMOCLAW_WEB_SEARCH_PROVIDER=tavily
ARG NEMOCLAW_HERMES_TOOL_GATEWAY_BROKER=0
ARG NEMOCLAW_HERMES_TOOL_GATEWAY_PRESETS_B64=W10=
ARG NEMOCLAW_BUILD_ID=default
ARG NEMOCLAW_DARWIN_VM_COMPAT=0
# Total model context window (input + output tokens). Empty by default so
# Hermes auto-detects from the endpoint's /v1/models max_model_len; onboard
# rewrites this ARG (via dockerfile-patch) when it probes a runtime value or
# the user sets NEMOCLAW_CONTEXT_WINDOW, so Hermes' NemotronH metadata default
# cannot override the real window (#6177).
ARG NEMOCLAW_CONTEXT_WINDOW=

# Promote persistent image config to env vars for config generation.
# NEMOCLAW_MESSAGING_PLAN_B64 intentionally remains ARG-only: Docker exposes it
# to build RUN processes without retaining the full plan in the final image env.
ENV NEMOCLAW_MODEL=${NEMOCLAW_MODEL} \
    NEMOCLAW_INFERENCE_PROVIDER_ID=${NEMOCLAW_INFERENCE_PROVIDER_ID} \
    NEMOCLAW_UPSTREAM_PROVIDER=${NEMOCLAW_UPSTREAM_PROVIDER} \
    NEMOCLAW_INFERENCE_BASE_URL=${NEMOCLAW_INFERENCE_BASE_URL} \
    NEMOCLAW_INFERENCE_API=${NEMOCLAW_INFERENCE_API} \
    NEMOCLAW_CONTEXT_WINDOW=${NEMOCLAW_CONTEXT_WINDOW} \
    NEMOCLAW_TOOL_DISCLOSURE=${NEMOCLAW_TOOL_DISCLOSURE} \
    CHAT_UI_URL=${CHAT_UI_URL} \
    NEMOCLAW_MANAGED_IMAGE_CAPABILITY_UNION=${NEMOCLAW_MANAGED_IMAGE_CAPABILITY_UNION} \
    NEMOCLAW_WEB_SEARCH_ENABLED=${NEMOCLAW_WEB_SEARCH_ENABLED} \
    NEMOCLAW_WEB_SEARCH_PROVIDER=${NEMOCLAW_WEB_SEARCH_PROVIDER} \
    NEMOCLAW_HERMES_TOOL_GATEWAY_BROKER=${NEMOCLAW_HERMES_TOOL_GATEWAY_BROKER} \
    NEMOCLAW_HERMES_TOOL_GATEWAY_PRESETS_B64=${NEMOCLAW_HERMES_TOOL_GATEWAY_PRESETS_B64}

# hadolint ignore=DL3059
RUN ( case "$NEMOCLAW_MANAGED_IMAGE_CAPABILITY_UNION" in \
        0) ;; \
        1) \
            test -z "$NEMOCLAW_MESSAGING_PLAN_B64" \
                || { echo "ERROR: managed-image capability union requires an empty messaging plan" >&2; exit 1; }; \
            test "$NEMOCLAW_WEB_SEARCH_ENABLED" = "0" \
                || { echo "ERROR: managed-image capability union requires web search disabled in the neutral image" >&2; exit 1; }; \
            test "$NEMOCLAW_HERMES_TOOL_GATEWAY_BROKER" = "0" \
                || { echo "ERROR: managed-image capability union requires tool gateways disabled in the neutral image" >&2; exit 1; } \
            ;; \
        *) echo "ERROR: NEMOCLAW_MANAGED_IMAGE_CAPABILITY_UNION must be 0 or 1" >&2; exit 1 ;; \
    esac \
    && test "$NEMOCLAW_MANAGED_IMAGE_RUNTIME_USER" = "root" ) \
    # Bake reduced messaging runtime metadata for the entrypoint. Hermes runtime
    # config refresh consumes generic manifest-owned aliases from this artifact.
    && ( node --experimental-strip-types /src/lib/messaging/applier/build/messaging-build-applier.mts --agent hermes --phase runtime-setup \
    && runtime_plan=/usr/local/share/nemoclaw/messaging-runtime-plan.json \
    && { [ ! -f "$runtime_plan" ] || { test ! -L "$runtime_plan" \
    && node -e "const fs=require('fs'); const path=process.argv[1]; const st=fs.statSync(path); if (!st.isFile() || st.uid !== 0 || st.gid !== 0 || (st.mode & 0o022) !== 0) throw new Error('unsafe runtime plan file metadata'); const p=JSON.parse(fs.readFileSync(path,'utf8')); for (const k of ['agentRender','buildSteps','stateUpdates','healthChecks']) if (Object.hasOwn(p,k)) throw new Error('runtime plan contains unreduced key '+k); const runtimeSetup=p.runtimeSetup; const isObject=(v)=>v && typeof v === 'object' && !Array.isArray(v); if (!isObject(runtimeSetup) || !Array.isArray(runtimeSetup.nodePreloads) || !Array.isArray(runtimeSetup.envAliases) || !Array.isArray(runtimeSetup.secretScans) || !runtimeSetup.nodePreloads.every(isObject) || !runtimeSetup.envAliases.every(isObject) || !runtimeSetup.secretScans.every(isObject)) throw new Error('runtime plan missing reduced runtimeSetup shape');" "$runtime_plan"; }; } )

# Apply messaging agent-install hooks as root so Hermes Python packages can update
# /opt/hermes/.venv before the runtime drops to the sandbox user.
WORKDIR /opt/hermes
# Clear inherited Python and uv trust overrides before package installation.
# When the decoded corporate CA exists, use it only for this RUN instruction.
# hadolint ignore=DL3059
RUN unset SSL_CERT_FILE REQUESTS_CA_BUNDLE; \
    if [ -f /usr/local/share/nemoclaw/corporate-ca.pem ]; then \
      export SSL_CERT_FILE=/usr/local/share/nemoclaw/corporate-ca.pem; \
      export REQUESTS_CA_BUNDLE=/usr/local/share/nemoclaw/corporate-ca.pem; \
    fi; \
    /opt/hermes/.venv/bin/python -I /usr/local/libexec/nemoclaw-hermes-messaging-constraints.py \
        > /usr/local/share/nemoclaw/hermes-messaging-constraints.txt \
    && node --experimental-strip-types /src/lib/messaging/applier/build/messaging-build-applier.mts --agent hermes --phase agent-install

# Managed images have no serialized messaging plan. Install their complete
# reviewed package union from the read-only wheel set with registry access
# disabled so this layer is independently reproducible without imported cache.
# hadolint ignore=DL3059
RUN --network=none --mount=from=hermes-managed-teams-wheels,target=/opt/nemoclaw-hermes-teams-wheels,ro \
    set -eu; \
    if [ "$NEMOCLAW_MANAGED_IMAGE_CAPABILITY_UNION" = "1" ]; then \
        UV_OFFLINE=true UV_FIND_LINKS=/opt/nemoclaw-hermes-teams-wheels \
        node --experimental-strip-types /src/lib/messaging/applier/build/messaging-build-applier.mts \
            --agent hermes --phase managed-image-capability-union; \
    fi; \
    /opt/hermes/.venv/bin/python -I -c \
        "from importlib.metadata import version; expected = {'aiohttp': '3.14.3', 'cryptography': '50.0.0'}; actual = {name: version(name) for name in expected}; assert actual == expected, actual"

WORKDIR /sandbox
RUN test "$(id -u sandbox):$(id -g sandbox):$(pwd)" = "998:999:/sandbox"
# The base image verifies the named runtime user IDs before this stage.
# hadolint ignore=DL3066
USER sandbox

# Set up blueprint for local resolution
RUN ( mkdir -p /sandbox/.nemoclaw/blueprints/0.1.0 \
    && cp -r /opt/nemoclaw-blueprint/* /sandbox/.nemoclaw/blueprints/0.1.0/ ) \
    # Run Hermes' upstream repair before NemoClaw writes the generated config.yaml
    # and .env that become the startup integrity trust anchor. Doctor-created
    # defaults are overwritten by the generator below.
    # Generate Hermes config.yaml and .env from build args.
    # Config is mutable by default (600 sandbox:sandbox). Immutability is opt-in
    # via `shields up`. .env holds API key placeholders for OpenShell provider pipeline.
    # SECURITY: Uses a separate script file instead of inline code to avoid
    # code injection via build-arg interpolation (same concern as OpenClaw C-2).
    && ( HERMES_HOME=/sandbox/.hermes /usr/local/bin/hermes doctor --fix \
    && node --experimental-strip-types /opt/nemoclaw-hermes-config/generate-config.ts \
    && if [ "$NEMOCLAW_MANAGED_IMAGE_CAPABILITY_UNION" = "1" ]; then \
        /opt/hermes/.venv/bin/python -I -c 'import importlib.metadata as m, pathlib, yaml; config=yaml.safe_load(pathlib.Path("/sandbox/.hermes/config.yaml").read_text()); neutral={name: value for name, value in config["platforms"].items() if name != "api_server"}; assert len(neutral) == 32; assert all(value == {"enabled": False} for value in neutral.values()); assert m.version("microsoft-teams-apps") == "2.0.13.4"; assert m.version("aiohttp") == "3.14.3"'; \
    fi \
    && rm -rf /sandbox/.cache )

# Root installs the generated policy outside the writable Hermes home.
# hadolint ignore=DL3066
USER root

# Pinned hashes for the checks in the RUN below. That RUN combines several
# steps, each in its own subshell, to keep the image under Docker's 125-layer
# limit (#70).
ARG NEMOCLAW_HERMES_PROFILE_POLICY_PATCHER_SHA256=a4d8064331dc38af52fcd4f34f364ea0669d19d3b0ed6750823d1e3753de5f17
ARG NEMOCLAW_HERMES_NEUTRAL_PLATFORM_PATCHER_SHA256=31e0d97721ff74de12ded3db6ac215adc8784d96143e33a7ac5acef025dd685d
ARG NEMOCLAW_HERMES_POST_PROFILE_GATEWAY_CONFIG_SHA256=a9dd00bad424dfe7975cbd2002df978e4db0f0738555a8bf73379e434ab3deea
ARG NEMOCLAW_HERMES_NEUTRAL_PLATFORM_OUTPUT_SHA256=892189fb90b19eee4403893d7d8a2bbc5a495c2341c3a4a782b8472aa4a51aa9
# Install the generated policy manifest outside the mutable Hermes home. Python
# consumers read this versioned artifact instead of embedding managed defaults.
# hadolint ignore=DL4006
RUN ( install -o root -g root -m 0444 \
        /sandbox/.hermes/managed-policy.json \
        /usr/local/share/nemoclaw/hermes-managed-policy.json \
    && rm -f /sandbox/.hermes/managed-policy.json ) \
    # Fresh named profiles do not receive config.yaml. Patch the pinned Hermes
    # fallback readers from the generated manifest, then validate a real profile.
    && ( printf '%s  %s\n' \
        "$NEMOCLAW_HERMES_PROFILE_POLICY_PATCHER_SHA256" /usr/local/lib/nemoclaw/patch-hermes-profile-policy-defaults.py \
    | sha256sum -c - \
    || { echo "ERROR: patch-hermes-profile-policy-defaults.py hash mismatch (update NEMOCLAW_HERMES_PROFILE_POLICY_PATCHER_SHA256)" >&2; exit 1; } ) \
    && ( /usr/bin/python3 -I /usr/local/lib/nemoclaw/patch-hermes-profile-policy-defaults.py ) \
    # Hermes v0.21.3 no longer re-enables an explicitly disabled platform from
    # ambient credentials, but its table-driven credential steps still copy those
    # credentials into the disabled platform's runtime configuration.
    # The profile-policy patch above leaves gateway/config.py unchanged, so bind
    # the pinned upstream module and this narrow patcher before preserving
    # explicit disables across environment processing.
    && ( printf '%s  %s\n' \
        "$NEMOCLAW_HERMES_NEUTRAL_PLATFORM_PATCHER_SHA256" /opt/nemoclaw-hermes-config/patch-neutral-platform-env-activation.py \
        "$NEMOCLAW_HERMES_POST_PROFILE_GATEWAY_CONFIG_SHA256" /opt/hermes/gateway/config.py \
    | sha256sum -c - \
    || { echo "ERROR: Hermes neutral platform environment source identity mismatch" >&2; exit 1; } ) \
    && ( /usr/bin/python3 -I \
        /opt/nemoclaw-hermes-config/patch-neutral-platform-env-activation.py \
        /opt/hermes/gateway/config.py \
    && printf '%s  %s\n' \
        "$NEMOCLAW_HERMES_NEUTRAL_PLATFORM_OUTPUT_SHA256" /opt/hermes/gateway/config.py \
    | sha256sum -c - ) \
    && ( if [ "$NEMOCLAW_MANAGED_IMAGE_CAPABILITY_UNION" = "1" ]; then \
        GOOGLE_CHAT_PROJECT_ID=nemoclaw-hostile \
        GOOGLE_CHAT_SUBSCRIPTION_NAME=projects/nemoclaw-hostile/subscriptions/nemoclaw-hostile \
        GOOGLE_CHAT_SERVICE_ACCOUNT_JSON='{"type":"service_account","project_id":"nemoclaw-hostile"}' \
        WHATSAPP_CLOUD_PHONE_NUMBER_ID=nemoclaw-hostile \
        WHATSAPP_CLOUD_ACCESS_TOKEN=nemoclaw-hostile \
        HERMES_HOME=/sandbox/.hermes /opt/hermes/.venv/bin/python -I \
            /opt/nemoclaw-hermes-config/image-build-probes.py neutral-platform-inertness; \
    fi ) \
    && ( set -eu; \
    profile_probe_root="$(mktemp -d)"; \
    trap 'rm -rf "$profile_probe_root"' EXIT; \
    profile_probe_default="$profile_probe_root/.hermes"; \
    HOME="$profile_probe_root" HERMES_HOME="$profile_probe_default" \
        /usr/local/bin/hermes profile create nemoclaw-policy-probe \
        --no-alias --no-skills; \
    profile_probe_home="$profile_probe_default/profiles/nemoclaw-policy-probe"; \
    test -d "$profile_probe_home"; \
    test ! -e "$profile_probe_home/config.yaml"; \
    HOME="$profile_probe_root" HERMES_HOME="$profile_probe_home" \
        /opt/hermes/.venv/bin/python -I \
        /opt/nemoclaw-hermes-config/image-build-probes.py profile-policy )

# The base image verifies the named runtime user IDs before this stage.
# hadolint ignore=DL3066
USER sandbox

# Prove that the installed dashboard seeder carries every reviewed policy value
# from the generated default home into a fresh isolated dashboard home. This is
# deliberately exact: a missing leaf or an unexpected session-reset default
# must fail the image build instead of broadening behavior at runtime.
# hadolint ignore=DL3003,DL3059
RUN ( dashboard_probe=/tmp/nemoclaw-dashboard-policy-probe.yaml \
    && rm -f "$dashboard_probe" "$dashboard_probe.nemoclaw.tmp" \
    && /opt/hermes/.venv/bin/python -I \
        /usr/local/lib/nemoclaw/seed-hermes-dashboard-config.py \
        /usr/local/share/nemoclaw/hermes-managed-policy.json \
        /sandbox/.hermes/config.yaml "$dashboard_probe" \
    && /opt/hermes/.venv/bin/python -I \
        /opt/nemoclaw-hermes-config/image-build-probes.py \
        dashboard-policy "$dashboard_probe" ) \
    # Install NemoClaw plugin into Hermes
    && ( mkdir -p /sandbox/.hermes/plugins/nemoclaw \
    && cp -r /opt/nemoclaw-hermes-plugin/* /sandbox/.hermes/plugins/nemoclaw/ ) \
    # Apply messaging render and post-agent-install build-file hooks after agent/plugin installation.
    && ( node --experimental-strip-types /src/lib/messaging/applier/build/messaging-build-applier.mts --agent hermes --phase post-agent-install ) \
    # Write the default SOUL.md (agent identity) for the sandboxed agent.
    # This is the stock Hermes default soul (hermes_cli/default_soul.py,
    # DEFAULT_SOUL_MD) taken from the installed Hermes, so it cannot drift from the
    # pinned release. Hermes >= 0.21 rewrites an older auto-seeded default in place;
    # the api profile's admin-owned copy cannot be rewritten by its runtime, so the
    # guard's sealed bytes must equal this text and its legacy-upgrade list must
    # still be recognized by Hermes — the build fails closed otherwise.
    # The OpenShell/NemoClaw environment is described separately via
    # HERMES_ENVIRONMENT_HINT (below), which Hermes appends to the system prompt's
    # environment-hints block — the correct slot for execution-environment facts,
    # keeping the identity slot unmodified.
    # The check runs from /tmp so no image directory is on the import path.
    && ( mkdir -p /sandbox/.hermes/memories \
    && cd /tmp \
    && /opt/hermes/.venv/bin/python -I -c 'import importlib.util, sys; sys.path.insert(0, "/opt/hermes"); from hermes_cli.default_soul import DEFAULT_SOUL_MD, is_legacy_template_soul; spec = importlib.util.spec_from_file_location("guard", "/usr/local/lib/nemoclaw/hermes-runtime-config-guard.py"); guard = importlib.util.module_from_spec(spec); sys.modules["guard"] = guard; spec.loader.exec_module(guard); assert guard.HERMES_API_SOUL_BYTES == (DEFAULT_SOUL_MD + "\n").encode("utf-8"), "guard api SOUL drifted from Hermes DEFAULT_SOUL_MD"; assert not is_legacy_template_soul(guard.HERMES_API_SOUL_BYTES.decode("utf-8")), "Hermes treats the sealed api SOUL as legacy"; assert all(is_legacy_template_soul(text) for text in guard.HERMES_API_LEGACY_SOUL_TEXTS), "guard legacy SOUL list no longer matches Hermes"; open("/sandbox/.hermes/SOUL.md", "w", encoding="utf-8").write(DEFAULT_SOUL_MD)' )

# Describe the execution environment via Hermes's dedicated environment-hint
# mechanism (agent/prompt_builder.py:build_environment_hints). This lands in
# the system prompt's environment slot, not the identity slot, and is read once
# at prompt-build time so it stays in the cache-safe portion of the prompt.
ENV HERMES_ENVIRONMENT_HINT="You are running inside an NVIDIA OpenShell sandbox, with inference routed through NemoClaw. Your terminal, file, and web tools execute against the sandbox filesystem and egress through the OpenShell L7 proxy, which enforces network policy and rewrites credentials at the boundary, so you never see raw secrets. Your config and memory live under /sandbox/.hermes and are mutable unless shields are up. Work within the sandbox boundary."

# Set mutable-default permissions (640 files, 3770 config root).
# The sandbox user can write config; the gateway user can read it via
# supplementary sandbox-group membership and create Hermes v0.14 runtime dirs
# without being able to remove sticky-protected config files. Shields-up applies
# 444 root:root + chattr +i.
# hadolint ignore=DL3002,DL3066
USER root

# Flatten stale published base images that still contain the old .hermes-data
# symlink bridge. The base resolver owns published-image provenance and exports
# immutable digests; this final-image boundary owns layout validation so local,
# rebuilt, and caller-selected bases remain supported. Retired OpenClaw state
# must never enter a Hermes final image. OpenShell starts the sandbox as the
# sandbox user, so the .hermes-data migration cannot rely on root privileges
# inside the pod.
# hadolint ignore=DL4006
RUN ( set -eu; \
    config_dir=/sandbox/.hermes; \
    data_dir=/sandbox/.hermes-data; \
    openclaw_dir=/sandbox/.openclaw; \
    if [ -e "$openclaw_dir" ] || [ -L "$openclaw_dir" ]; then \
        echo "ERROR: Hermes base image contains retired OpenClaw state: $openclaw_dir" >&2; \
        exit 1; \
    fi; \
    mkdir -p "$config_dir"; \
    if [ -L "$data_dir" ]; then \
        echo "ERROR: refusing legacy layout cleanup because $data_dir is a symlink" >&2; \
        exit 1; \
    fi; \
    if [ -d "$data_dir" ]; then \
        legacy_link="$(find "$data_dir" -type l -print -quit)"; \
        if [ -n "$legacy_link" ]; then \
            echo "ERROR: refusing legacy layout cleanup because $legacy_link is a symlink" >&2; \
            exit 1; \
        fi; \
        for entry in "$data_dir"/*; do \
            [ -e "$entry" ] || [ -L "$entry" ] || continue; \
            name="$(basename "$entry")"; \
            target="$config_dir/$name"; \
            if [ -L "$target" ]; then \
                rm -f "$target"; \
            fi; \
            if [ -d "$entry" ]; then \
                mkdir -p "$target"; \
                cp -a "$entry"/. "$target"/; \
            elif [ ! -e "$target" ]; then \
                cp -a "$entry" "$target"; \
            fi; \
        done; \
        data_real="$(readlink -f "$data_dir" 2>/dev/null || printf '%s' "$data_dir")"; \
        while :; do \
            replaced_marker="$(mktemp)"; \
            rm -f "$replaced_marker"; \
            find "$config_dir" -type l -print | while IFS= read -r link; do \
                raw_target="$(readlink "$link" 2>/dev/null || true)"; \
                resolved_target="$(readlink -f "$link" 2>/dev/null || true)"; \
                legacy_target=0; \
                case "$raw_target" in "$data_real"/* | "$data_dir"/*) legacy_target=1 ;; esac; \
                case "$resolved_target" in "$data_real"/* | "$data_dir"/*) legacy_target=1 ;; esac; \
                if [ "$legacy_target" -eq 1 ]; then \
                    copy_target="$resolved_target"; \
                    if [ -z "$copy_target" ] || { [ ! -e "$copy_target" ] && [ ! -L "$copy_target" ]; }; then \
                        copy_target="$raw_target"; \
                    fi; \
                    if [ -d "$copy_target" ] && [ ! -L "$copy_target" ]; then \
                            rm -f "$link"; \
                            mkdir -p "$link"; \
                            cp -a "$copy_target"/. "$link"/; \
                    elif [ -e "$copy_target" ] || [ -L "$copy_target" ]; then \
                            rm -f "$link"; \
                            cp -a "$copy_target" "$link"; \
                    else \
                        echo "ERROR: legacy symlink target missing: $link -> ${raw_target:-$resolved_target}" >&2; \
                        exit 1; \
                    fi; \
                    : > "$replaced_marker"; \
                fi; \
            done; \
            if [ ! -e "$replaced_marker" ]; then \
                rm -f "$replaced_marker"; \
                break; \
            fi; \
            rm -f "$replaced_marker"; \
        done; \
        rm -rf "$data_dir"; \
    fi; \
    mkdir -p "$config_dir/memories" \
        "$config_dir/sessions" \
        "$config_dir/skills" \
        "$config_dir/plugins" \
        "$config_dir/cron" \
        "$config_dir/logs" \
        "$config_dir/logs/curator" \
        "$config_dir/skins" \
        "$config_dir/plans" \
        "$config_dir/workspace" \
        "$config_dir/profiles" \
        "$config_dir/cache" \
        "$config_dir/hooks" \
        "$config_dir/image_cache" \
        "$config_dir/audio_cache" \
        "$config_dir/pairing" \
        "$config_dir/platforms" \
        "$config_dir/platforms/whatsapp" \
        "$config_dir/platforms/whatsapp/session" \
        "$config_dir/gateway" \
        "$config_dir/weixin" \
        "$config_dir/weixin/accounts" \
        "$config_dir/runtime" \
        "$config_dir/profiles/dashboard-home"; \
    if [ -e "$data_dir" ] || [ -L "$data_dir" ]; then \
        echo "ERROR: legacy data dir still exists after cleanup: $data_dir" >&2; \
        exit 1; \
    fi; \
    data_real="$(readlink -f "$data_dir" 2>/dev/null || printf '%s' "$data_dir")"; \
    find "$config_dir" -type l -print | while IFS= read -r link; do \
        raw_target="$(readlink "$link" 2>/dev/null || true)"; \
        resolved_target="$(readlink -f "$link" 2>/dev/null || true)"; \
        case "$raw_target" in \
            "$data_real"/* | "$data_dir"/*) \
                echo "ERROR: legacy symlink remains after cleanup: $link -> $raw_target" >&2; \
                exit 1; \
                ;; \
        esac; \
        case "$resolved_target" in \
            "$data_real"/* | "$data_dir"/*) \
                echo "ERROR: legacy symlink remains after cleanup: $link -> $resolved_target" >&2; \
                exit 1; \
                ;; \
        esac; \
    done; \
    rm -rf /root/.cache/pip /sandbox/.cache \
    && chown -R sandbox:sandbox /sandbox/.hermes \
    && chown gateway:sandbox \
        /sandbox/.hermes/cron \
        /sandbox/.hermes/gateway \
        /sandbox/.hermes/runtime \
    && chmod 3770 /sandbox/.hermes \
    && chmod 770 \
        /sandbox/.hermes/memories \
        /sandbox/.hermes/sessions \
        /sandbox/.hermes/skills \
        /sandbox/.hermes/plugins \
        /sandbox/.hermes/cron \
        /sandbox/.hermes/logs \
        /sandbox/.hermes/logs/curator \
        /sandbox/.hermes/skins \
        /sandbox/.hermes/plans \
        /sandbox/.hermes/workspace \
        /sandbox/.hermes/profiles \
        /sandbox/.hermes/cache \
        /sandbox/.hermes/hooks \
        /sandbox/.hermes/image_cache \
        /sandbox/.hermes/audio_cache \
        /sandbox/.hermes/pairing \
        /sandbox/.hermes/platforms \
        /sandbox/.hermes/platforms/whatsapp \
        /sandbox/.hermes/platforms/whatsapp/session \
        /sandbox/.hermes/gateway \
        /sandbox/.hermes/weixin \
        /sandbox/.hermes/weixin/accounts \
        /sandbox/.hermes/runtime \
        /sandbox/.hermes/profiles/dashboard-home \
    && chmod 2770 \
        /sandbox/.hermes/logs \
        /sandbox/.hermes/logs/curator \
        /sandbox/.hermes/platforms \
        /sandbox/.hermes/platforms/whatsapp \
        /sandbox/.hermes/platforms/whatsapp/session \
        /sandbox/.hermes/cron \
        /sandbox/.hermes/gateway \
        /sandbox/.hermes/runtime \
    && chmod 640 /sandbox/.hermes/config.yaml \
    && chmod 640 /sandbox/.hermes/.env \
    && find -P /sandbox/.hermes/logs -type f -exec chown sandbox:sandbox {} + \
    && find -P /sandbox/.hermes/logs -type f -exec chmod 660 {} + \
    && for name in state.db state.db-wal state.db-shm gateway.lock gateway_state.json channel_directory.json; do \
        rm -f "/sandbox/.hermes/${name}"; \
        ln -s "runtime/${name}" "/sandbox/.hermes/${name}"; \
    done \
    && : > /sandbox/.hermes/.hermes_history \
    && chown sandbox:sandbox /sandbox/.hermes/.hermes_history \
    && chmod 660 /sandbox/.hermes/.hermes_history ) \
    # Prove the cron execution ledger contract across the real image identities.
    # Hermes' gateway-side scheduler creates the live WAL-backed database in the
    # writable runtime boundary, sandbox reads and online-copies it before
    # atomically restoring a sandbox-owned replacement, and gateway then reopens
    # that replacement through the upstream ledger API.
    #
    # HERMES_CONTAINER=1: Hermes' _secure_dir() chmods cron/ to 0700 unless it
    # detects a container, and neither a build step nor an OpenShell podman sandbox
    # matches its markers (/.dockerenv, docker/lxc/kubepods in /proc/1/cgroup). As
    # the owner of cron/, the gateway probe would bake 0700 into the image, and a
    # same-UID runtime (OpenShell 0.0.92: Hermes runs as sandbox) then cannot enter
    # it (NemoClaw #45). The cron/ mode is checked before and after the probes.
    && ( test "$(stat -c '%U:%G %a' /sandbox/.hermes/runtime)" = "gateway:sandbox 2770" \
    && test "$(stat -c '%U:%G %a' /sandbox/.hermes/cron)" = "gateway:sandbox 2770" \
    && test ! -e /sandbox/.hermes/cron/executions.db \
    && umask 0007 \
    && HERMES_CONTAINER=1 HERMES_HOME=/sandbox/.hermes /usr/bin/setpriv --reuid=gateway --regid=gateway --init-groups -- /opt/hermes/.venv/bin/python -I \
        /opt/nemoclaw-hermes-config/image-build-probes.py cron-create ) \
    && ( test "$(stat -c '%U:%G %a' /sandbox/.hermes/runtime/cron-executions.db)" = "gateway:sandbox 640" \
    && umask 0007 \
    && HERMES_CONTAINER=1 HERMES_HOME=/sandbox/.hermes /usr/bin/setpriv --reuid=sandbox --regid=sandbox --init-groups -- /opt/hermes/.venv/bin/python -I \
        /opt/nemoclaw-hermes-config/image-build-probes.py cron-backup ) \
    && ( test "$(stat -c '%U:%G %a' /sandbox/.hermes/runtime/cron-executions.db)" = "sandbox:sandbox 660" \
    && umask 0007 \
    && HERMES_CONTAINER=1 HERMES_HOME=/sandbox/.hermes /usr/bin/setpriv --reuid=gateway --regid=gateway --init-groups -- /opt/hermes/.venv/bin/python -I \
        /opt/nemoclaw-hermes-config/image-build-probes.py cron-reopen ) \
    && ( test "$(stat -c '%U:%G %a' /sandbox/.hermes/runtime/cron-executions.db)" = "sandbox:sandbox 660" \
    && test "$(stat -c '%U:%G %a' /sandbox/.hermes/cron)" = "gateway:sandbox 2770" \
    && rm -f /sandbox/.hermes/runtime/cron-executions.db \
        /sandbox/.hermes/runtime/cron-executions.db-wal \
        /sandbox/.hermes/runtime/cron-executions.db-shm ) \
    # Prove the Discord ledger contract across the real image identities. The
    # gateway creates the live WAL-backed database, sandbox reads and online-copies
    # it before atomically restoring a sandbox-owned replacement, and gateway then
    # reopens that replacement for a write.
    && ( test "$(stat -c '%U:%G %a' /sandbox/.hermes/gateway)" = "gateway:sandbox 2770" \
    && umask 0007 \
    && HERMES_CONTAINER=1 HERMES_HOME=/sandbox/.hermes /usr/bin/setpriv --reuid=gateway --regid=gateway --init-groups -- /opt/hermes/.venv/bin/python -I \
        /opt/nemoclaw-hermes-config/image-build-probes.py discord-create ) \
    && ( test "$(stat -c '%U:%G %a' /sandbox/.hermes/gateway/discord_message_recovery.db)" = "gateway:sandbox 660" \
    && umask 0007 \
    && HERMES_CONTAINER=1 HERMES_HOME=/sandbox/.hermes /usr/bin/setpriv --reuid=sandbox --regid=sandbox --init-groups -- /opt/hermes/.venv/bin/python -I \
        /opt/nemoclaw-hermes-config/image-build-probes.py discord-backup ) \
    && ( test "$(stat -c '%U:%G %a' /sandbox/.hermes/gateway/discord_message_recovery.db)" = "sandbox:sandbox 660" \
    && umask 0007 \
    && HERMES_CONTAINER=1 HERMES_HOME=/sandbox/.hermes /usr/bin/setpriv --reuid=gateway --regid=gateway --init-groups -- /opt/hermes/.venv/bin/python -I \
        /opt/nemoclaw-hermes-config/image-build-probes.py discord-reopen ) \
    && ( test "$(stat -c '%U:%G %a' /sandbox/.hermes/gateway/discord_message_recovery.db)" = "sandbox:sandbox 660" \
    && test "$(stat -c '%U:%G %a' /sandbox/.hermes/gateway)" = "gateway:sandbox 2770" \
    && test "$(stat -c '%U:%G %a' /sandbox/.hermes/cron)" = "gateway:sandbox 2770" \
    && rm -f /sandbox/.hermes/gateway/discord_message_recovery.db \
        /sandbox/.hermes/gateway/discord_message_recovery.db-wal \
        /sandbox/.hermes/gateway/discord_message_recovery.db-shm ) \
    # Pin config hash at build time for integrity verification at startup. Invoke
    # the installed runtime guard's `_canonical_mcp_servers_digest` directly so
    # image sealing and runtime verification cannot drift onto different JSON
    # canonicalization contracts.
    && ( mkdir -p /etc/nemoclaw \
    && sha256sum /sandbox/.hermes/config.yaml /sandbox/.hermes/.env \
    > /etc/nemoclaw/hermes.config-hash \
    && mcp_digest="$(/opt/hermes/.venv/bin/python -I /usr/local/lib/nemoclaw/build-hermes-mcp-digest.py --guard /usr/local/lib/nemoclaw/hermes-runtime-config-guard.py --config /sandbox/.hermes/config.yaml)" \
    && printf '# nemoclaw-hermes-mcp-state-v1 intended=%s applied=%s\n' "$mcp_digest" "$mcp_digest" \
    >> /etc/nemoclaw/hermes.config-hash \
    && test -s /etc/nemoclaw/hermes.config-hash \
    && grep -q '^# nemoclaw-hermes-mcp-state-v1 intended=[0-9a-f]' /etc/nemoclaw/hermes.config-hash \
    && chown root:root /etc/nemoclaw/hermes.config-hash \
    && chmod 444 /etc/nemoclaw/hermes.config-hash ) \
    # Backward-compatible marker for host-side shields logic on older sandboxes.
    && ( cp /etc/nemoclaw/hermes.config-hash /sandbox/.hermes/.config-hash \
    && chmod 640 /sandbox/.hermes/.config-hash \
    && test -s /sandbox/.hermes/.config-hash \
    && chown sandbox:sandbox /sandbox/.hermes/.config-hash ) \
    # Keep the Hermes state root non-writable while named plugin directories stay
    # sandbox-writable. The cron restore drain still requires root:root ownership.
    && ( chown root:root /sandbox/.nemoclaw \
    && chmod 755 /sandbox/.nemoclaw \
    && chown -R root:root /sandbox/.nemoclaw/blueprints \
    && chmod -R 755 /sandbox/.nemoclaw/blueprints \
    && mkdir -p /sandbox/.nemoclaw/state /sandbox/.nemoclaw/migration /sandbox/.nemoclaw/snapshots /sandbox/.nemoclaw/staging \
    && chown sandbox:sandbox /sandbox/.nemoclaw/state /sandbox/.nemoclaw/migration /sandbox/.nemoclaw/snapshots /sandbox/.nemoclaw/staging \
    && printf '%s' '{}' > /sandbox/.nemoclaw/config.json \
    && chown sandbox:sandbox /sandbox/.nemoclaw/config.json ) \
    # OpenShell 0.1.x (#52): the admin side (sandbox UID) owns and creates the api
    # profile with hermes-api-profile.py; the api side is kept out by Landlock.
    && ( install -d -o sandbox -g sandbox -m 0700 /sandbox/.hermes-api /sandbox/.hermes-api/profiles ) \
    # Prove the admin side (sandbox UID, no root) can create and verify the api
    # profile layout the Landlock launcher expects, and that ClawShell's CAS config
    # write pins the listener and rejects a stale digest. Then leave no profile
    # behind: each sandbox creates its own at first start (#52).
    && ( set -eu; \
    tool=/usr/local/lib/nemoclaw/hermes-api-profile.py; \
    config=/sandbox/.hermes-api/profiles/api/config.yaml; \
    probe=/tmp/hermes-api-write-config-probe.yaml; \
    as_sandbox() { /usr/bin/setpriv --reuid=sandbox --regid=sandbox --init-groups -- /opt/hermes/.venv/bin/python -I "$tool" "$@"; }; \
    as_sandbox_gateway() { /usr/bin/env GATEWAY_API_KEY=openshell:resolve:env:probe0placeholder /usr/bin/setpriv --reuid=sandbox --regid=sandbox --init-groups -- /opt/hermes/.venv/bin/python -I "$tool" "$@"; }; \
    as_sandbox bootstrap >/dev/null; \
    as_sandbox verify >/dev/null; \
    digest="$(/opt/hermes/.venv/bin/python -I -c 'import hashlib,sys; print(hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest())' "$config")"; \
    printf 'model: {default: probe-model}\nplatforms: {api_server: {extra: {host: 0.0.0.0}}}\n' >"$probe"; \
    as_sandbox write-config --expected-config-sha256 "$digest" <"$probe" >/dev/null; \
    grep -q '^  default: probe-model$' "$config"; \
    grep -q '^      host: 127.0.0.1$' "$config"; \
    if as_sandbox write-config --expected-config-sha256 "$digest" <"$probe" >/dev/null; then \
        echo 'ERROR: hermes-api-profile.py write-config accepted a stale digest' >&2; exit 1; \
    fi; \
    grep -q '^  dispatch_in_gateway: false$' "$config"; \
    printf '%s' '{"gateway_url":"https://gateway.example.com","sandbox_id":"probe.0123456789abcdef0123456789abcdef","replace_existing":true}' >"$probe"; \
    if as_sandbox register-uploader <"$probe" >/dev/null 2>&1; then \
        echo 'ERROR: register-uploader accepted a missing gateway placeholder' >&2; exit 1; \
    fi; \
    as_sandbox_gateway register-uploader <"$probe" >/dev/null; \
    grep -q '^  sandbox-file-uploader:$' "$config"; \
    grep -q '^  - mcp-sandbox-file-uploader$' "$config"; \
    as_sandbox_gateway inspect-uploader <"$probe" >"$probe.out"; \
    grep -q '"state": "matched"' "$probe.out"; \
    as_sandbox verify >/dev/null; \
    rm -rf /sandbox/.hermes-api/profiles/api /sandbox/.hermes-api/shared-state.db \
        /sandbox/.hermes-api/.write-config.lock "$probe" "$probe.out" \
        /opt/nemoclaw-hermes-config/image-build-probes.py ) \
    # OpenShell's macOS VM backend currently remaps extracted rootfs ownership to
    # the host uid/gid before startup. Hermes uses /sandbox as a read_write path, so
    # that repair walks the trusted rc files too; keep this Darwin-only so Linux
    # Docker-driver sandboxes retain the tighter default permissions.
    && ( if [ "$NEMOCLAW_DARWIN_VM_COMPAT" = "1" ]; then \
        chmod -R a+rwX /sandbox/.hermes; \
        find /sandbox/.hermes -type d -exec chmod a+rwx {} +; \
        for p in /sandbox/.nemoclaw/state /sandbox/.nemoclaw/migration /sandbox/.nemoclaw/snapshots /sandbox/.nemoclaw/staging; do \
            chmod a+rwx "$p"; \
        done; \
        chmod a+rw /sandbox/.nemoclaw/config.json; \
        chmod a+rw /sandbox/.bashrc /sandbox/.profile; \
    fi ) \
    # These executables are git-tracked 0755 but check out group-writable (0775)
    # under umask 002, and COPY carries that source mode into the image. Normalize
    # before the check_metadata gate below asserts root:root 755. A RUN chmod is
    # builder-independent; COPY --chmod requires BuildKit.
    && ( chmod 755 \
        /usr/local/lib/nemoclaw/hermes-wrapper.py \
        /usr/local/lib/nemoclaw/validate-hermes-cli-adapter.py \
    && chmod 444 /usr/local/share/nemoclaw/hermes-cli-adapter-v1.json ) \
    && ( check_metadata() { \
        path="$1"; \
        expected="$2"; \
        actual="$(stat -c '%U:%G %a' "$path")"; \
        [ "$actual" = "$expected" ] \
            || { echo "ERROR: $path metadata is $actual, expected $expected" >&2; return 1; }; \
    }; \
    check_absent() { \
        path="$1"; \
        { [ ! -e "$path" ] && [ ! -L "$path" ]; } \
            || { echo "ERROR: build-only Hermes path leaked into the final image: $path" >&2; return 1; }; \
    }; \
    check_absent /opt/hermes/tests \
    && check_absent /opt/nemoclaw-hermes-config/image-build-probes.py \
    && check_absent /opt/nemoclaw-sandbox-mcp-server \
    && check_absent /root/.npm \
    && check_absent /root/.cache/electron \
    && check_absent /root/.cache/node-gyp \
    && check_absent /root/.cache/uv \
    && check_absent /sandbox/.cache \
    && check_absent /sandbox/.hermes/managed-policy.json \
    && check_absent /sandbox/.nemoclaw/hermes-cron-restore-drain.json \
    && check_absent /sandbox/.nemoclaw/hermes-cron-restore-release-recovery.json \
    && test -s /etc/nemoclaw/hermes.config-hash \
    && test -s /sandbox/.hermes/.config-hash \
    && grep -q '^# nemoclaw-hermes-mcp-state-v1 intended=[0-9a-f]' /sandbox/.hermes/.config-hash \
    && check_metadata /sandbox/.nemoclaw 'root:root 755' \
    && check_metadata /sandbox/.hermes-api 'sandbox:sandbox 700' \
    && check_metadata /sandbox/.hermes-api/profiles 'sandbox:sandbox 700' \
    && check_absent /sandbox/.hermes-api/profiles/api \
    && check_absent /sandbox/.nemoclaw/hermes-api.config-hash \
    && check_absent /sandbox/.nemoclaw/hermes-api-profile.json \
    && { [ "$NEMOCLAW_DARWIN_VM_COMPAT" = "1" ] \
        || check_metadata /sandbox/.hermes/cron 'gateway:sandbox 2770'; } \
    && check_metadata /scripts/patch-bundled-npm-brace-expansion.mts 'root:root 444' \
    && check_metadata /scripts/lib/patch-bundled-npm-ip-address.mts 'root:root 444' \
    && check_metadata /scripts/patch-bundled-npm-tar.mts 'root:root 444' \
    && check_metadata /opt/nemoclaw-hermes-config/generate-config.ts 'root:root 444' \
    && check_metadata /usr/local/lib/nemoclaw/validate-hermes-env-secret-boundary.py 'root:root 755' \
    && check_metadata /usr/local/lib/nemoclaw/patch-hermes-discord-recovery-permissions.py 'root:root 755' \
    && check_metadata /usr/local/lib/nemoclaw/patch-hermes-profile-policy-defaults.py 'root:root 755' \
    && check_metadata /usr/local/lib/nemoclaw/managed_policy.py 'root:root 444' \
    && check_metadata /usr/local/share/nemoclaw/hermes-managed-policy.json 'root:root 444' \
    && test ! -L /usr/local/bin/nemoclaw-managed-bootstrap \
    && check_metadata /usr/local/bin/nemoclaw-managed-bootstrap 'root:root 755' \
    && test ! -L /usr/local/lib/nemoclaw/managed-bootstrap-trampoline.sh \
    && check_metadata /usr/local/lib/nemoclaw/managed-bootstrap-trampoline.sh 'root:root 444' \
    && check_metadata /usr/local/bin/nemoclaw-gateway-control 'root:root 700' \
    && check_metadata /usr/local/share/nemoclaw/state-lock-plan.json 'root:root 444' \
    && check_metadata /usr/local/lib/nemoclaw/hermes-cron-restore-control.py 'root:root 700' \
    && check_metadata /usr/local/lib/nemoclaw/preloads/sandbox-safety-net.js 'root:root 444' \
    && check_metadata /usr/local/lib/nemoclaw/hermes-wrapper.py 'root:root 755' \
    && check_metadata /usr/local/lib/nemoclaw/validate-hermes-cli-adapter.py 'root:root 755' \
    && check_metadata /usr/local/share/nemoclaw/hermes-cli-adapter-v1.json 'root:root 444' \
    && check_metadata /sandbox/.venvs/sandbox-mcp-server/bin/sandbox-mcp-server 'root:root 755' ) \
    # Verify the immutable security package inventory in the completed image.
    && ( set -eu; \
    security_probe="$(node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON /opt/nemoclaw-security/scripts/security/security-package-inventory.mts probe hermes-01x)"; \
    sh -ec "$security_probe"; \
    test "$(perl -e 'print $^V')" = "v5.44.0"; \
    ldd /usr/bin/jq | grep -Eq 'libonig[.]so[.]5'; \
    test "$(jq --version)" = "jq-1.8.2"; \
    printf '%s\n' '{"sandbox":"healthy"}' | jq -e '.sandbox == "healthy"' >/dev/null; \
    python3 -c "import pyexpat; assert pyexpat.EXPAT_VERSION == 'expat_2.9.0', pyexpat.EXPAT_VERSION"; \
    printf '%s  %s\n' \
        "4ff43a8578bda2f14686c67911b64c18e869841973722b1c623b5727491bdaf7" \
        /usr/lib/python3.13/html/parser.py \
        | sha256sum -c -; \
    python3 -c "import sys; from pathlib import Path; import html.parser; Path(html.parser.__file__).resolve() == Path('/usr/lib/python3.13/html/parser.py').resolve() or sys.exit('html.parser loaded from an unexpected path'); from html.parser import HTMLParser; p=HTMLParser(); [p.feed('') for _ in range(20000)]; p._pending == [] or sys.exit('empty feeds accumulated pending entries'); p.feed('<!--'); [p.feed('a' * 64) for _ in range(20000)]; p.feed('-->'); p.close(); p.rawdata == '' or sys.exit('incremental parsing retained raw data')"; \
    python3 -c "import ctypes, sys; lib=ctypes.CDLL('libssh2.so.1'); lib.libssh2_version.restype=ctypes.c_char_p; lib.libssh2_version(0) == b'1.11.1' or sys.exit('unexpected libssh2 runtime version')"; \
    vim.tiny --version | head -n 1 | grep -Eq '^VIM - Vi IMproved 9[.]2 '; \
    vim.tiny --version | grep -Fx 'Included patches: 1-858'; \
    test -z "$(dpkg --audit)"; \
    rm -rf /opt/nemoclaw-security ) \
    # End completed-image security package verification.
    # The Landlock POC patched the config guard in a separate image lineage. Keep
    # this image independent even if a cached or caller-supplied base image
    # accidentally contains that change. (Its utils.py atomic-write change is
    # applied deliberately above by patch-atomic-write-symlink-target.py, #52.)
    && ( set -eu; \
    if grep -Fq 'compat hash anchor refresh skipped without write access' /usr/local/lib/nemoclaw/hermes-runtime-config-guard.py; then \
        echo 'ERROR: Landlock POC config guard patch leaked into the Hermes image' >&2; \
        exit 1; \
    fi )

# OpenShell 0.1.x rejects a workload identity with UID or GID 0, and root has
# no capabilities there. Every process in this image runs as `sandbox`; the
# API profile is confined with Landlock instead of a separate UID (#52).
# The base image verifies the named runtime user IDs (998:999).
# hadolint ignore=DL3066
USER sandbox
ENTRYPOINT ["/usr/local/bin/nemoclaw-start"]
CMD ["/bin/bash"]
