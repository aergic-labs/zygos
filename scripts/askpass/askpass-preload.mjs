/**
 * Aergic SSH askpass - Windows Node preload (no cmd.exe, no custom .exe).
 * Copyright (c) 2026 Aergic Labs, LLC
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Loaded via NODE_OPTIONS=--import=file:///... when SSH_ASKPASS points directly
 * at the IDE's Electron binary (ELECTRON_RUN_AS_NODE=1). Reads the unmodified
 * prompt from process.report, queries the extension host over the named pipe,
 * writes the reply to stdout, and exits before Node ever loads argv[1].
 */

import * as net from "node:net";

function decodeOctalEscapes(str) {
  if (!str) return str;
  const matches = str.match(/(?:\\[0-7]{3})+/g);
  if (!matches) return str;
  let result = str;
  for (const match of matches) {
    const octals = match.match(/\\([0-7]{3})/g);
    if (!octals) continue;
    const bytes = octals.map((oct) => parseInt(oct.slice(1), 8));
    result = result.replace(match, Buffer.from(bytes).toString("utf8"));
  }
  return result;
}

const socketPath = process.env.AERGIC_SSH_ASKPASS_HANDLE || "";
const expectedNode = process.env.AERGIC_SSH_ASKPASS_NODE || "";
const isAskpassProcess =
  Boolean(socketPath) &&
  Boolean(expectedNode) &&
  process.execPath.toLowerCase() === expectedNode.toLowerCase();

if (isAskpassProcess) {
  // process.argv[1] is rewritten with path.resolve() by Node; the diagnostic
  // report preserves the raw CreateProcessW argv[1] prompt string.
  process.report.excludeNetwork = true;
  const report = process.report.getReport();
  const cmdLine = report?.header?.commandLine;
  const rawPrompt = Array.isArray(cmdLine) && typeof cmdLine[1] === "string"
    ? cmdLine[1]
    : (process.argv[1] || "");

  if (!rawPrompt) {
    process.exit(1);
  }

  const prompt = decodeOctalEscapes(rawPrompt);
  const token = process.env.AERGIC_SSH_ASKPASS_TOKEN || "";
  const promptType = process.env.SSH_ASKPASS_PROMPT || "";

  await new Promise((resolve) => {
    const client = net.createConnection(socketPath);
    let response = "";

    const finish = (code) => {
      try { client.end(); } catch { /* ignore */ }
      resolve();
      process.exit(code);
    };

    client.on("connect", () => {
      client.write(JSON.stringify({ request: prompt, token, promptType }) + "\n");
    });

    client.on("data", (data) => {
      response += data.toString();
      if (!response.includes("\n")) return;
      try {
        const parsed = JSON.parse(response.trim());
        if (parsed.confirmed === true) {
          if (promptType !== "confirm") {
            process.stdout.write("yes\n");
          }
          finish(0);
        } else if (parsed.confirmed === false || parsed.cancelled) {
          finish(1);
        } else if (parsed.password !== undefined) {
          process.stdout.write(String(parsed.password));
          finish(0);
        } else {
          finish(1);
        }
      } catch {
        finish(1);
      }
    });

    client.on("error", () => finish(1));
  });
}
