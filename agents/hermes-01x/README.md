# Hermes image for OpenShell 0.1.x

This directory builds the Hermes image for OpenShell 0.1.x
(derekhsu/NemoClaw#52). It started as a copy of `agents/hermes/` at
`7ca4d04159` and is rewritten here for the 0.1.x permission model:

- every process runs as the `sandbox` user (OpenShell 0.1.x rejects UID/GID 0,
  and root has no capabilities);
- the API profile runs under a Landlock self-restriction instead of the
  separate `hermesapi` UID.

Production sandboxes run OpenShell 0.1.7 and use this image. `agents/hermes/`
follows upstream NemoClaw `v0`, which targets OpenShell 0.0.116. It no longer
contains the fork's OpenShell 0.0.92 image, its API profile, its managed
default, or its uploader. Fix a Hermes problem for the production sandboxes in
this directory.

- Build and publish: `.github/workflows/hermes-01x-image.yaml`. Input the
  release date (e.g. `2026.11.7`); it publishes
  `openshell01x-hermes-<semver>-<release>` plus `-amd64`/`-arm64`, with the
  Hermes version read from `Dockerfile.base`. It never moves `latest` or
  `hermes-<calver>`. Before tagging, the workflow fails if either platform
  image has more than 115 layers. Docker's overlay2 storage driver refuses an
  image with more than 125 layers; Podman has no such limit (#70). To add a
  build step, extend an existing `RUN` instruction.
- Build without publishing: `.github/workflows/hermes-01x-image-verify.yaml`
  (#98) builds `Dockerfile.base` and `Dockerfile` on amd64 and arm64 for pull
  requests to `feat/image-only-cli` that change this directory (except
  `Dockerfile.tools`), the security package inventory, a shared file that
  `Dockerfile` copies, a script that the workflow runs, or the workflow file.
  It also runs manually. The `paths` list in the workflow names the files and
  directory patterns. The workflow exports the base image to an OCI layout and
  passes it to the final build as a build context, so the final build does not
  pull the base image from a registry. The workflow has a read-only token, no
  registry login, and no secrets, so it cannot push an image. It applies the
  same 115-layer limit to the final image.
- Tools image (#74): `Dockerfile.tools` adds the document, PDF/OCR, media,
  browser, and workspace tools of the OpenClaw tools image to a published
  image pinned by `BASE_IMAGE`. It is verified by
  `.github/workflows/hermes-tools-image-verify.yaml` and published as
  `<base tag>-tools.<n>` by `.github/workflows/hermes-01x-tools-image.yaml`.
  `n` starts at 1 for each base tag, so the `tools.2`, `tools.3`, and `tools.4`
  below mean the releases on the `2026.11.13` base. The API profile browser
  fix (#82) first ships in `openshell01x-hermes-0.21.3-2026.12.11-tools.2`.
  Its Python packages are in the system interpreter: run them with
  `/usr/bin/python3`, because `python3` on `PATH` is Hermes' own virtual
  environment. From `2026.11.13-tools.2`, the Hermes browser tools run the pinned
  agent-browser on the image's Chromium: `config.yaml` sets
  `browser.backend: "off"` (no Browser Use CLI fetched by `uvx`) and
  `/etc/chromium.d/nemoclaw-openshell` adds the flags OpenShell's seccomp
  needs. The dashboard config seeder copies the gateway config only when
  every managed section matches the managed policy
  (`/usr/local/share/nemoclaw/hermes-managed-policy.json`). `tools.2` changed
  only `config.yaml`, so the Dashboard got no model (#79). From `tools.3`,
  the policy also sets and manages `browser.backend`. Hermes enables only the
  tools in the API profile's `platform_toolsets.api_server`: `file` and
  `skills` by default, plus `mcp-sandbox-file-uploader` after ClawShell
  registers the uploader. A sandbox administrator may add
  others, such as `browser`; the API side cannot change its own config.
  `Dockerfile.tools` runs `patch-tools-api-landlock.py` so the API launcher
  can read `/etc/chromium.d` (#82); the standard image's launcher is
  unchanged. The API profile's HOME is read-only, so
  `/etc/chromium.d/nemoclaw-openshell` (from `chromium-openshell.sh`) sets
  `CHROME_CONFIG_HOME` to a new mode-0700 directory under TMPDIR when
  Chromium cannot create a directory in HOME. Each browser start leaves one
  `chromium-config.*` directory in the API profile's `tmp/`; nothing removes
  them. Opening a website also needs a network policy rule with `tls: skip`
  for the Chromium binary. See `docs/modification/2026-11-17-hermes-tools-image.md`.
- There is no `manifest.yaml` here on purpose: the NemoClaw CLI discovers
  agents from `agents/*/manifest.yaml`, and the CLI's Hermes agent remains
  `agents/hermes/`. This image is consumed by ClawShell only.
- ClawShell's `runtime/hermes/` overlay is adapted separately
  (derekhsu/clawshell-gateway#254).

## Credential boundary (OpenShell 0.1.x)

Children of the OpenShell supervisor see provider credentials only as
placeholders. OpenShell replaces a placeholder with the real value when a
request leaves the sandbox.

- Endpoint-bound credentials resolve only through the placeholder in the
  environment, which carries a stable handle
  (`openshell:resolve:env:s<64 hex>_NAME`) or a revision (`v<n>_NAME`). A bare
  `openshell:resolve:env:NAME` fails with `credential_unavailable` (#34).
- A provider value that is not a static credential reaches children as its raw
  value. Raw provider keys are therefore not a fixed list.

`hermes-mcp-config-transaction.py add` accepts
`Authorization: Bearer openshell:resolve:env:NAME` and:

1. refuses `NAME` when it is reserved in
   `openshell-child-visible-credentials.v0.1.7.json` or uses the `v<n>_` or
   `s<64 hex>_` placeholder namespace;
2. refuses `NAME` unless the transaction's own environment holds an OpenShell
   placeholder for it, which rejects raw (non-secret) values;
3. stores `Bearer <that placeholder>`. OpenShell resolves a placeholder by
   value, so the running gateway can use it even though its own environment
   predates a provider attached after the sandbox started; a `${NAME}`
   reference would expand from that stale environment. Re-attaching the
   provider issues a new handle: `inspect` then reports a mismatch and the
   server must be added again (a non-forced `remove` still recognizes it).

Regenerate the manifest for a new OpenShell release from
`google_cloud.rs`, `provider_credentials.rs` and `secrets.rs` in
`openshell-core`, and `grpc/policy.rs` in `openshell-server`, and record their
blob ids and SHA-256 in `generation.upstreamSourceEvidence`.

## OpenShell 0.0.x leftovers (unused on 0.1.x)

OpenShell 0.1.x has no `inference.local`; ClawShell writes the provider
connection with `write-model-config` and `hermes-api-profile.py write-config`
after Hermes starts. These parts still describe the 0.0.x route and are not
used on 0.1.x. Remove them in a separate change (#34):

- `Dockerfile` defaults `NEMOCLAW_INFERENCE_BASE_URL` to
  `https://inference.local/v1`, so the build-time `config.yaml` points at it
  until ClawShell rewrites the model routing.
- `runtime-config-guard.py` keeps the managed-default commands
  (`write-managed-default` and related) and `start.sh` keeps
  `reload-managed-default`. They need root, which 0.1.x workloads do not have,
  and ClawShell no longer calls them (derekhsu/clawshell-gateway#267).
