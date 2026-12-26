/*
 * Copyright (c) 2026 Aergic Labs, LLC
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { execFileSync } from "node:child_process";

export interface OpenSshVersion {
  readonly major: number;
  readonly minor: number;
}

const versionCache = new Map<string, OpenSshVersion | null>();

/** Parse `OpenSSH_8.5p1` / `OpenSSH_for_Windows_8.1p1` from `ssh -V` output. */
export function parseOpenSshVersion(output: string): OpenSshVersion | null {
  const m = /OpenSSH(?:_for_Windows)?_(\d+)\.(\d+)/i.exec(output);
  if (!m) return null;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  if (!Number.isInteger(major) || !Number.isInteger(minor)) return null;
  return { major, minor };
}

export function isOpenSshAtLeast(
  version: OpenSshVersion | null | undefined,
  minMajor: number,
  minMinor: number,
): boolean {
  if (!version) return false;
  if (version.major !== minMajor) return version.major > minMajor;
  return version.minor >= minMinor;
}

/** Probe `ssh -V` once per binary path and cache the parsed version. */
export function getOpenSshVersion(sshPath = "ssh"): OpenSshVersion | null {
  if (versionCache.has(sshPath)) {
    return versionCache.get(sshPath) ?? null;
  }
  let parsed: OpenSshVersion | null = null;
  try {
    // OpenSSH writes version info to stderr; capture both streams.
    const out = execFileSync(sshPath, ["-V"], {
      timeout: 3_000,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    parsed = parseOpenSshVersion(out);
  } catch (err) {
    const e = err as { stderr?: string | Buffer; stdout?: string | Buffer };
    const text = `${String(e?.stderr ?? "")}\n${String(e?.stdout ?? "")}`;
    parsed = parseOpenSshVersion(text);
  }
  versionCache.set(sshPath, parsed);
  return parsed;
}
