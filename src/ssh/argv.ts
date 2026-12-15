/*
 * Copyright (c) 2026 Aergic Labs, LLC
 * SPDX-License-Identifier: AGPL-3.0-only
 */

/**
 * ssh argv builders. Option parsing is ended with `--` before the
 * destination, and the destination is validated so it cannot be read as an
 * option even if `--` handling changes.
 */

import { parseSshDestination, validateSshDestination } from "./destination";

/** ssh argv for the session child: options, `--`, destination, then `sh`. */
export function sessionSshArgs(sshArgs: string[], destination: string): string[] {
  return [...sshArgs, "--", destination, "sh"];
}

/** ssh argv for terminal invocations: options, `--`, alias. */
export function sshTerminalArgs(
  alias: string,
  opts: { configFile?: string; tcpTimeoutSeconds?: number },
): string[] {
  validateSshDestination(parseSshDestination(alias));
  const args: string[] = [];
  if (opts.tcpTimeoutSeconds && opts.tcpTimeoutSeconds > 0) {
    args.push("-o", `ConnectTimeout=${opts.tcpTimeoutSeconds}`);
  }
  if (opts.configFile) args.push("-F", opts.configFile);
  args.push("--", alias);
  return args;
}

/**
 * Dynamic forward args. Loopback-only so a squatter on the other family's
 * wildcard bind is not silently accepted, and ExitOnForwardFailure so a
 * bind clash fails the connect instead of running unforwarded.
 */
export function socksForwardArgs(port: number): string[] {
  return ["-o", "ExitOnForwardFailure=yes", "-D", `127.0.0.1:${port}`];
}
