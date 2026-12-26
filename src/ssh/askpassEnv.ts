/*
 * Copyright (c) 2026 Aergic Labs, LLC
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { getOpenSshVersion, isOpenSshAtLeast } from "./sshVersion";

export interface BuildAskpassEnvOptions {
  handle: string;
  token: string;
  nodePath: string;
  askpassScript: string;
  askpassMain: string;
  sshPath?: string;
  platform?: NodeJS.Platform;
}

export interface AskpassLaunchConfig {
  env: Record<string, string>;
  /** Extra ssh CLI args needed for safety (e.g. disabling keyboard-interactive
   *  on Windows with OpenSSH < 8.5 where server prompts lack the `(user@host)` prefix). */
  extraSshArgs: string[];
}

/**
 * Build SSH_ASKPASS env vars and any safety ssh args.
 *
 * On Windows, avoids `askpass.cmd` / `cmd.exe` completely: points `SSH_ASKPASS`
 * straight at `nodePath` (`ELECTRON_RUN_AS_NODE=1`) with `NODE_OPTIONS=--import=...`
 * loading `askpass-preload.mjs`. On OpenSSH < 8.5 (no `(user@host)` prefix on
 * keyboard-interactive prompts), disables `KbdInteractiveAuthentication` so a
 * malicious server cannot send leading `-` Node flags as argv[1].
 */
export function buildAskpassEnv(opts: BuildAskpassEnvOptions): AskpassLaunchConfig {
  const platform = opts.platform ?? process.platform;
  const extraSshArgs: string[] = [];

  if (platform === "win32") {
    const preloadPath = opts.askpassScript.endsWith(".mjs")
      ? opts.askpassScript
      : path.join(path.dirname(opts.askpassMain), "askpass-preload.mjs");
    const ver = getOpenSshVersion(opts.sshPath ?? "ssh");
    if (!isOpenSshAtLeast(ver, 8, 5)) {
      extraSshArgs.push("-o", "KbdInteractiveAuthentication=no");
    }
    const env: Record<string, string> = {
      SSH_ASKPASS: opts.nodePath,
      SSH_ASKPASS_REQUIRE: "force",
      ELECTRON_RUN_AS_NODE: "1",
      NODE_OPTIONS: `--import=${pathToFileURL(preloadPath).href}`,
      AERGIC_SSH_ASKPASS_HANDLE: opts.handle,
      AERGIC_SSH_ASKPASS_TOKEN: opts.token,
      AERGIC_SSH_ASKPASS_NODE: opts.nodePath,
      AERGIC_SSH_ASKPASS_MAIN: opts.askpassMain,
    };
    if (!process.env.DISPLAY) env.DISPLAY = "zygos";
    return { env, extraSshArgs };
  }

  const env: Record<string, string> = {
    SSH_ASKPASS: opts.askpassScript,
    SSH_ASKPASS_REQUIRE: "force",
    ELECTRON_RUN_AS_NODE: "1",
    AERGIC_SSH_ASKPASS_HANDLE: opts.handle,
    AERGIC_SSH_ASKPASS_TOKEN: opts.token,
    AERGIC_SSH_ASKPASS_NODE: opts.nodePath,
    AERGIC_SSH_ASKPASS_MAIN: opts.askpassMain,
  };
  if (!process.env.DISPLAY) env.DISPLAY = "zygos";
  return { env, extraSshArgs };
}
