# shellcheck shell=sh
# SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
# SPDX-License-Identifier: Apache-2.0
#
# Installed as /etc/chromium.d/nemoclaw-openshell in the Hermes tools image.
# The Debian /usr/bin/chromium wrapper (dash, no set -e or set -u) sources it
# before it runs /usr/lib/chromium/chromium.

# OpenShell sandbox flags; see agents/hermes-01x/Dockerfile.tools (#74).
export CHROMIUM_FLAGS="$CHROMIUM_FLAGS --no-sandbox --no-zygote --disable-gpu"

# Chromium keeps its crash database under the default user data directory,
# $HOME/.config/chromium, even when --user-data-dir is given. The API profile's
# HOME is read-only under its Landlock launcher, so Chromium's crash handler
# gets no database and Chromium exits (#82). When Chromium cannot create a
# directory in HOME, point CHROME_CONFIG_HOME at a new mode-0700 directory.
# - Probe with mktemp -d and remove the probe: under Landlock, [ -w ] reports
#   a read-only HOME as writable.
# - A new mktemp -d directory (mode 0700) per start, never a fixed path that
#   another process could have replaced with a symbolic link.
# - Keep CHROME_CONFIG_HOME or XDG_CONFIG_HOME when the caller set either.
if [ -z "${CHROME_CONFIG_HOME:-}" ] && [ -z "${XDG_CONFIG_HOME:-}" ]; then
  _nemoclaw_home_ok=0
  if [ -n "${HOME:-}" ]; then
    _nemoclaw_probe_dir=$HOME
    if [ -d "$HOME/.config" ]; then
      _nemoclaw_probe_dir=$HOME/.config
    fi
    if _nemoclaw_probe=$(mktemp -d "$_nemoclaw_probe_dir/.nemoclaw-chromium-probe.XXXXXX" 2>/dev/null); then
      rmdir "$_nemoclaw_probe" 2>/dev/null || :
      _nemoclaw_home_ok=1
    fi
  fi
  if [ "$_nemoclaw_home_ok" -eq 0 ]; then
    for _nemoclaw_base in "${TMPDIR:-}" "${HOME:+$HOME/tmp}" "${HOME:+$HOME/.cache}" /tmp; do
      if [ -z "$_nemoclaw_base" ] || [ ! -d "$_nemoclaw_base" ]; then
        continue
      fi
      if _nemoclaw_dir=$(mktemp -d "$_nemoclaw_base/chromium-config.XXXXXX" 2>/dev/null); then
        export CHROME_CONFIG_HOME="$_nemoclaw_dir"
        break
      fi
    done
  fi
  unset _nemoclaw_home_ok _nemoclaw_probe_dir _nemoclaw_probe _nemoclaw_base _nemoclaw_dir
fi
