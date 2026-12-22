# SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
# SPDX-License-Identifier: Apache-2.0

"""Preserve the base image HTTP stack during messaging package resolution."""

from importlib.metadata import PackageNotFoundError, version

# The Hermes 0.1.x base ships httpx and httpcore; newer bases ship httpx2 and
# httpcore2. Constrain whichever distributions are installed, and fail closed
# when none are so the resolver can never replace the base HTTP stack.
constraints = []
for name in ("httpx", "httpcore", "httpx2", "httpcore2"):
    try:
        constraints.append(f"{name}=={version(name)}")
    except PackageNotFoundError:
        continue
if not constraints:
    raise SystemExit("no base image HTTP distribution found to constrain")
print("\n".join(constraints))
