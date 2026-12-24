#!/usr/bin/env -S node --experimental-strip-types
// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TARGET = "openai-http-DOcjcMkY.mjs";
const CONTEXT = "internal-runtime-context-D5iQhnLo.mjs";
// createAssistantTextStream lives here; the patch relies on its update/complete contract.
const STATE = "server-chat-state-CXDho8sm.mjs";
const REVIEWED = {
  [TARGET]: "11c1ca1c31b478b8b744149109784c85f63b8046ed4a4a0ccec1de64149f8f8b",
  [CONTEXT]: "cb45f3c13615feb12fe58667caeb15ed566dd43e203ed6833949b85e2e85dd31",
  [STATE]: "f9ee61a6042ccad16af3f0faa23091faaca5c7e73b5e90bd130cb1c4fd773d43",
  "regexp-BZyMFTlj.mjs": "35bc25bc6ec71a81fbd9548a563731c410228d746be3daff57b833ab833632c4",
};
const IMPORT = `import { g as stripInternalRuntimeContext } from "./${CONTEXT}";\n`;
const MARKER = "/* nemoclaw: sanitize internal context before append-only SSE */";

// Keep the canonical 2026.10.5 stripper. Its streaming mode withholds an
// incomplete delimiter line. Item text is item-local, as in the native stream.
// The 2026.10.5 final-answer projector already filters; this covers events
// without a message phase, which reach the SSE writer unfiltered.
export const STREAM_HELPER = `${MARKER}
function createNemoClawInternalContextStream() {
\tlet itemId;
\tlet raw = "";
\tlet shown = "";
\tconst clean = (text, final) => {
\t\tconst cleaned = stripInternalRuntimeContext(final ? text : text.replace(/\\r+$/, ""), { streaming: !final });
\t\treturn final ? cleaned : cleaned.trimEnd();
\t};
\treturn {
\t\tproject(data) {
\t\t\tif (typeof data?.text !== "string" && typeof data?.delta !== "string") return data;
\t\t\tif (data.itemId !== itemId) {
\t\t\t\titemId = data.itemId;
\t\t\t\traw = "";
\t\t\t\tshown = "";
\t\t\t}
\t\t\t// Mirror the native append-only merge: keyed item text is item-local, and an
\t\t\t// unkeyed non-prefix snapshot is appended by its delta.
\t\t\tif (typeof data.text !== "string") raw += data.delta;
\t\t\telse if (!data.itemId && !data.replace && !data.text.startsWith(raw)) raw += data.delta ?? data.text;
\t\t\telse raw = data.text;
\t\t\tconst text = clean(raw, false);
\t\t\tconst delta = text.startsWith(shown) ? text.slice(shown.length) : "";
\t\t\tshown = text;
\t\t\treturn { ...data, text, delta };
\t\t},
\t\tfinish() {
\t\t\tconst text = clean(raw, true);
\t\t\treturn text !== shown && text.startsWith(shown) ? { itemId, text, delta: text.slice(shown.length) } : undefined;
\t\t}
\t};
}
`;

const REPLACEMENTS = [
  [
    "\tconst textStream = createAssistantTextStream(Boolean(toolChoice.constraint));",
    "\tconst internalContextStream = createNemoClawInternalContextStream();\n\tconst textStream = createAssistantTextStream(Boolean(toolChoice.constraint));",
  ],
  [
    "\t\t\tconst { delta: content, replacement } = textStream.update(evt.data);",
    "\t\t\tconst { delta: content, replacement } = textStream.update(internalContextStream.project(evt.data));",
  ],
  [
    '\t\t\tconst text = textStream.complete(finalResultText, finalToolCalls ? "" : "No response from OpenClaw.");',
    '\t\t\tconst contextTail = internalContextStream.finish();\n\t\t\tif (contextTail) {\n\t\t\t\tconst { delta: tailContent } = textStream.update(contextTail);\n\t\t\t\tif (tailContent) writeChatCompletionChoice(res, streamIdentity, { content: tailContent });\n\t\t\t}\n\t\t\tconst text = textStream.complete(finalResultText, finalToolCalls ? "" : "No response from OpenClaw.");',
  ],
] as const;

function sha256(source: string): string {
  return createHash("sha256").update(source).digest("hex");
}

export function patchInternalContextSseText(source: string): string {
  let original = source;
  if (source.includes(MARKER)) {
    original = original.replace(IMPORT + STREAM_HELPER, () => "");
    for (const [before, after] of REPLACEMENTS) original = original.replace(after, () => before);
  }
  if (sha256(original) !== REVIEWED[TARGET]) {
    throw new Error("OpenClaw SSE handler differs from reviewed 2026.10.5 bytes");
  }
  let patched = original;
  for (const [before, after] of REPLACEMENTS) {
    const count = original.split(before).length - 1;
    if (count !== 1) {
      throw new Error(
        `OpenClaw SSE anchor must appear once in the reviewed handler; found ${count}: ${before.trim().slice(0, 60)}`,
      );
    }
    patched = patched.replace(before, () => after);
  }
  patched = IMPORT + STREAM_HELPER + patched;
  if (source !== original && source !== patched) throw new Error("OpenClaw SSE patch is partial");
  return patched;
}

export function patchOpenClawInternalContextSse(dist: string, audit = false): string {
  const version = JSON.parse(
    fs.readFileSync(path.join(dist, "..", "package.json"), "utf8"),
  ).version;
  if (version === "2026.3.11" || version === "2026.4.24") return "skipped-legacy-fixture";
  if (version !== "2026.10.5")
    throw new Error(`OpenClaw ${version} is not reviewed for the SSE patch`);
  const targets = fs.readdirSync(dist).filter((file) => /^openai-http-.*\.mjs$/.test(file));
  if (targets.length !== 1 || targets[0] !== TARGET)
    throw new Error("Expected one reviewed OpenClaw SSE handler");
  for (const [file, hash] of Object.entries(REVIEWED)) {
    if (file === TARGET) continue;
    if (sha256(fs.readFileSync(path.join(dist, file), "utf8")) !== hash) {
      throw new Error(`OpenClaw ${file} differs from reviewed 2026.10.5 bytes`);
    }
  }
  const file = path.join(dist, TARGET);
  const source = fs.readFileSync(file, "utf8");
  const patched = patchInternalContextSseText(source);
  if (source === patched) return "already-patched";
  if (audit) throw new Error("OpenClaw internal-context SSE patch is not applied");
  fs.writeFileSync(file, patched);
  return "patched";
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const audit = args[0] === "--audit";
  const dist = args[audit ? 1 : 0];
  try {
    if (!dist || args.length !== (audit ? 2 : 1))
      throw new Error(
        "Usage: patch-openclaw-internal-context-sse.mts [--audit] <openclaw-dist-dir>",
      );
    console.log(
      `INFO: OpenClaw internal-context SSE ${patchOpenClawInternalContextSse(dist, audit)}`,
    );
  } catch (error) {
    console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
