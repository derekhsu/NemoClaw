#!/usr/bin/env bash
# SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
# SPDX-License-Identifier: Apache-2.0
#
# Phase 3 fixtures for the OpenClaw tools image (issue #16) and the Hermes
# tools image (issue #74): Chromium, Python Playwright, offline frontend
# builds, p5.js, and for Hermes the agent-browser CLI.
# Run the same way as run-phase2.sh, with no network. Any attempt to
# download a browser or package fails the check.

# Checks are called indirectly through check().
# shellcheck disable=SC2329

set -uo pipefail

# shellcheck source=tools/openclaw-tools-image/fixtures/lib.sh
source "$(dirname "$0")/lib.sh"

TOOLS=/usr/local/share/nemoclaw-tools

write_page() {
  cat >page.html <<'HTML'
<!doctype html>
<html>
<body>
  <input id="name">
  <button id="greet" onclick="document.getElementById('greeting').textContent = 'Hello, ' + document.getElementById('name').value">Greet</button>
  <p id="greeting"></p>
</body>
</html>
HTML
}

# Fill the name, click the button, check the greeting, save a screenshot.
# Usage: browser_journey URL SCREENSHOT [EXECUTABLE]
browser_journey() {
  # HOME=/sandbox exercises the default Playwright browser lookup.
  HOME=${PW_HOME:-/sandbox} "$PY" - "$@" <<'PY'
import sys
from playwright.sync_api import sync_playwright
url, shot = sys.argv[1], sys.argv[2]
executable = sys.argv[3] if len(sys.argv) > 3 else None
with sync_playwright() as p:
    browser = p.chromium.launch(headless=True, executable_path=executable)
    print("browser", browser.version)
    page = browser.new_page()
    page.goto(url)
    page.fill("#name", "Claw")
    page.click("#greet")
    page.wait_for_function("document.querySelector('#greeting').textContent === 'Hello, Claw'")
    page.screenshot(path=shot)
    browser.close()
PY
  test -s "$2"
  cp "$2" "$OUT/files/"
}

chromium_cli() {
  write_page
  chromium --version | grep -F 156.0.8078.149
  chromium --headless --no-sandbox --disable-gpu --disable-dev-shm-usage \
    --user-data-dir="$WORK/chromium-profile" --window-size=800,600 \
    --screenshot="$WORK/chromium-cli.png" "file://$WORK/page.html"
  test -s chromium-cli.png
}

playwright_default() {
  write_page
  test -f /sandbox/.cache/ms-playwright/chromium_headless_shell-1248/INSTALLATION_COMPLETE
  browser_journey "file://$WORK/page.html" "$WORK/playwright-default.png"
}

playwright_shared() {
  # Evidence for sharing Debian Chromium with Playwright. Debian Chromium's
  # crash handler needs a writable home directory.
  write_page
  PW_HOME=$HOME browser_journey "file://$WORK/page.html" "$WORK/playwright-shared.png" /usr/lib/chromium/chromium
}

frontend_offline() {
  pnpm --version | grep -Fx 12.27.0
  cp -a "$TOOLS/frontend-template" app
  cd app || return
  test -d node_modules/.pnpm
  pnpm run build
  pnpm exec parcel build index.html --dist-dir bundle --no-source-maps
  pnpm exec html-inline bundle/index.html >bundle.html
  test -s bundle.html
  if grep -Eq '<script[^>]+src=' bundle.html; then
    echo "bundle.html still loads an external script"
    return 1
  fi
  cp bundle.html "$OUT/files/frontend-bundle.html"
  cd "$WORK" || return
  browser_journey "file://$WORK/app/bundle.html" "$WORK/frontend-bundle.png"
}

p5js() {
  cat >sketch.html <<HTML
<!doctype html>
<html>
<body>
<script src="file://$TOOLS/p5/p5.min.js"></script>
<script>
function setup() { createCanvas(200, 100); background(255, 0, 0); noLoop(); }
</script>
</body>
</html>
HTML
  HOME=/sandbox "$PY" - "$WORK/sketch.html" "$WORK/p5.png" <<'PY'
import sys
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    page = browser.new_page()
    page.goto("file://" + sys.argv[1])
    page.wait_for_selector("canvas")
    pixel = page.evaluate("Array.from(document.querySelector('canvas').getContext('2d').getImageData(10, 10, 1, 1).data)")
    print("pixel", pixel)
    assert pixel[:3] == [255, 0, 0], pixel
    page.screenshot(path=sys.argv[2])
    browser.close()
PY
  cp p5.png "$OUT/files/"
}

# The Hermes browser tool drives Chromium through the base image's
# agent-browser with no browser settings of its own. agent-browser starts the
# Debian /usr/bin/chromium wrapper, and /etc/chromium.d/nemoclaw-openshell adds
# the flags that OpenShell's seccomp requires (#27, #74).
agent_browser() {
  local ab=/opt/hermes/node_modules/.bin/agent-browser flags=/etc/chromium.d/nemoclaw-openshell out procs rc=0
  test "$(stat -c '%U:%G %a' "$flags")" = "root:root 644"
  # The line is shell code for the wrapper, matched literally.
  # shellcheck disable=SC2016
  grep -Fx 'export CHROMIUM_FLAGS="$CHROMIUM_FLAGS --no-sandbox --no-zygote --disable-gpu"' "$flags"
  printf '<!doctype html><title>fixture</title><h1>agent-browser fixture</h1>\n' >agent-browser.html
  unset AGENT_BROWSER_EXECUTABLE_PATH AGENT_BROWSER_ARGS AGENT_BROWSER_CHROME_FLAGS
  export AGENT_BROWSER_SOCKET_DIR=$WORK/agent-browser
  mkdir -p "$AGENT_BROWSER_SOCKET_DIR"
  "$ab" --version
  timeout 90 "$ab" open "file://$WORK/agent-browser.html" || rc=1
  out=$(timeout 60 "$ab" get text h1) || rc=1
  # The browser process runs /usr/lib/chromium/chromium with the wrapper's flags.
  procs=$(pgrep -cf '^/usr/lib/chromium/chromium .*--no-sandbox.*--no-zygote' || true)
  "$ab" close --all || true
  echo "$out"
  echo "chromium processes with the OpenShell flags: $procs"
  [ "$rc" -eq 0 ] && [ "$procs" -gt 0 ] && grep -q 'agent-browser fixture' <<<"$out"
}

# The Hermes API profile runs Chromium with a HOME it cannot write (#82).
# Chromium keeps its crash database under $HOME/.config/chromium even with
# --user-data-dir, and headless Chromium without --user-data-dir creates its
# profile there too. /etc/chromium.d/nemoclaw-openshell must point Chromium at
# a new private directory under TMPDIR in both cases.
chromium_readonly_home() {
  local home=$WORK/readonly-home tmp=$WORK/readonly-home-tmp out
  mkdir -p "$home" "$tmp"
  chmod 0500 "$home"
  printf '<!doctype html><title>readonly</title><h1>read-only home fixture</h1>\n' >readonly-home.html
  out=$(env -u CHROME_CONFIG_HOME -u XDG_CONFIG_HOME HOME="$home" TMPDIR="$tmp" \
    timeout 60 chromium --headless=new --dump-dom "file://$WORK/readonly-home.html")
  grep -q 'read-only home fixture' <<<"$out"
  out=$(env -u CHROME_CONFIG_HOME -u XDG_CONFIG_HOME HOME="$home" TMPDIR="$tmp" \
    timeout 60 chromium --headless=new --user-data-dir="$WORK/readonly-home-profile" \
    --dump-dom "file://$WORK/readonly-home.html")
  grep -q 'read-only home fixture' <<<"$out"
  test ! -e "$home/.config"
  # One new mode-0700 directory per start.
  find "$tmp" -mindepth 1 -maxdepth 1 -printf '%f %m\n'
  [ "$(find "$tmp" -mindepth 1 -maxdepth 1 -type d -name 'chromium-config.*' -perm 0700 | wc -l)" -eq 2 ]
  [ "$(find "$tmp" -mindepth 1 -maxdepth 1 | wc -l)" -eq 2 ]
}

# A named profile has no config.yaml. It must still get the built-in browser
# tools, not the Browser Use CLI, and opening a page must not run uvx (#83). A
# uvx that records its calls comes first on PATH.
hermes_profile_browser() {
  local home=$WORK/profile-root profile
  profile=$home/.hermes/profiles/fixture
  mkdir -p "$home/bin"
  printf '#!/bin/sh\necho "$*" >>%s/uvx-calls\nexit 1\n' "$home" >"$home/bin/uvx"
  chmod 0755 "$home/bin/uvx"
  HOME=$home HERMES_HOME=$home/.hermes hermes profile create fixture --no-alias --no-skills >/dev/null
  test ! -e "$profile/config.yaml"
  printf '<!doctype html><title>profile</title><h1>named profile fixture</h1>\n' >profile-browser.html
  (
    cd /opt/hermes && HOME=$home HERMES_HOME=$profile PATH=$home/bin:$PATH \
      AGENT_BROWSER_SOCKET_DIR=$WORK/profile-agent-browser \
      python3 -I -W ignore - "file://$WORK/profile-browser.html" <<'PY'
import json
import sys

sys.path.insert(0, "/opt/hermes")
import model_tools
from tools import browser_tool
from tools.browser_tool_lifecycle import cleanup_browser
from tools.browser_use_cli import get_browser_backend, is_browser_use_cli_mode

assert get_browser_backend() == "off", repr(get_browser_backend())
assert not is_browser_use_cli_mode(), "Browser Use CLI mode"
names = {d["function"]["name"] for d in model_tools.get_tool_definitions(enabled_toolsets=["browser"], quiet_mode=True)}
assert {"browser_navigate", "browser_snapshot"} <= names and "browser_exec" not in names, sorted(names)
try:
    result = json.loads(browser_tool.browser_navigate(sys.argv[1], task_id="profile-fixture"))
finally:
    cleanup_browser("profile-fixture")
assert result.get("success") and "named profile fixture" in result.get("snapshot", ""), result
print("named profile: built-in browser tools")
PY
  ) || return 1
  if [ -e "$home/uvx-calls" ]; then
    cat "$home/uvx-calls"
    return 1
  fi
}

check chromium_cli chromium_cli
check playwright_default playwright_default
check playwright_shared playwright_shared
check frontend_offline frontend_offline
check p5js p5js
if [ "$AGENT" = hermes ]; then
  check agent_browser agent_browser
  check chromium_readonly_home chromium_readonly_home
  check hermes_profile_browser hermes_profile_browser
fi

finish
