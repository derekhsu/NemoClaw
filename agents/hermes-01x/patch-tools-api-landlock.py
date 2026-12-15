#!/usr/bin/env python3
# SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
# SPDX-License-Identifier: Apache-2.0
"""Let the API profile's Chromium wrapper read /etc/chromium.d in the Hermes tools image (derekhsu/NemoClaw#82).

Usage: patch-tools-api-landlock.py <hermes-api-landlock-exec.py>

The Debian /usr/bin/chromium wrapper reads /etc/chromium.d before it runs
/usr/lib/chromium/chromium, and the tools image puts the OpenShell flags there
(Dockerfile.tools). The API profile's Landlock launcher grants /etc entry by
entry, without /etc/chromium.d. When a sandbox administrator enables the
browser tools for the API profile, the wrapper therefore exits with code 2
("cannot open /etc/chromium.d/*") before it runs Chromium.

This script adds /etc/chromium.d to the launcher's read-only /etc entries. It
runs only in Dockerfile.tools; the standard image keeps the launcher as it is.
The launcher must have exactly the SHA-256 of the launcher in BASE_IMAGE, and
the result must have exactly the pinned SHA-256. Any other input or result
fails and leaves the file unchanged. Update both hashes when the launcher
changes.
"""

import hashlib
import os
import sys

BASE_SHA256 = "def8e5059b48b8c71716ac05293c87ac97f57161233fc1f4c92c2dbf4df5af30"
PATCHED_SHA256 = "c9ed42c01ba461f48e8d2da5fc51b9122b8de71f8b795b136366864ce6a310f7"

# The end of ETC_READ_ONLY in the launcher, and its replacement.
ANCHOR = '    "/etc/openshell-tls",\n    "/etc/python3",\n)\n'
REPLACEMENT = (
    '    "/etc/openshell-tls",\n'
    '    "/etc/python3",\n'
    "    # Hermes tools image (#82): Chromium's OpenShell flags.\n"
    '    "/etc/chromium.d",\n'
    ")\n"
)


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print("usage: patch-tools-api-landlock.py <hermes-api-landlock-exec.py>", file=sys.stderr)
        return 2
    path = argv[1]
    with open(path, "rb") as source:
        data = source.read()
    if hashlib.sha256(data).hexdigest() != BASE_SHA256:
        print(f"{path}: SHA-256 differs from the BASE_IMAGE launcher; update this patch", file=sys.stderr)
        return 1
    text = data.decode("utf-8")
    if text.count(ANCHOR) != 1:
        print(f"{path}: the end of ETC_READ_ONLY was not found exactly once", file=sys.stderr)
        return 1
    patched = text.replace(ANCHOR, REPLACEMENT).encode("utf-8")
    if hashlib.sha256(patched).hexdigest() != PATCHED_SHA256:
        print(f"{path}: patched SHA-256 differs from PATCHED_SHA256", file=sys.stderr)
        return 1
    st = os.stat(path)
    tmp = f"{path}.patch-tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        with os.fdopen(fd, "wb") as out:
            out.write(patched)
        os.chmod(tmp, st.st_mode & 0o7777)
        os.replace(tmp, path)
    except BaseException:
        if os.path.lexists(tmp):
            os.unlink(tmp)
        raise
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
