/*
 * Copyright (c) 2026 Aergic Labs, LLC
 * SPDX-License-Identifier: AGPL-3.0-only
 */

/**
 * Busybox bootstrap on the remote.
 *
 * Vendored static busybox binaries (x64, arm64) ship in tools/busybox/.
 * On first connect the binary is streamed over SSH stdin using only `cat`,
 * `chmod`, `mkdir` (all universal POSIX utilities). After that every
 * command runs through the vendored sh with busybox at the front of PATH.
 *
 * Phases:
 *   1. Probe (single call): HOME, arch, busybox present, install present.
 *   2. Bootstrap (if needed, single call): stream binary + mkdir/chmod/install.
 *   3. Post-bootstrap: everything via busybox sh.
 *
 * Install location: $HOME/.ssh-remote/bin/ (persists across reboots,
 * avoids /tmp noexec).
 */

import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import type { ISshConnection, ExecResult } from "../ssh/connection";
import type { Logger } from "../common/logger";

/** Subdirectory under $HOME for the vendored toolset. */
export const REMOTE_DIR_NAME = ".ssh-remote";
/** Must match packageVersion in tools/busybox/checksums.json. */
const BUNDLED_BUSYBOX_VERSION = "1.37.0-r35";
/** Full path to the busybox tools dir on the remote. */
export function remoteToolsDir(home: string): string {
  return `${home}/${REMOTE_DIR_NAME}/bin`;
}
/** Path to the busybox binary itself on the remote. */
export function remoteBusyboxPath(home: string): string {
  return `${remoteToolsDir(home)}/busybox`;
}
/** Path to the vendored sh on the remote. */
export function remoteShPath(home: string): string {
  return `${remoteToolsDir(home)}/sh`;
}

// --- Agent forwarding (SOCKS forward owns the forwarded agent socket) ---

/**
 * Remote side of agent forwarding for one window: the remote HOME and the
 * per-window symlink the window's terminals use as SSH_AUTH_SOCK.
 */
export interface AgentForward {
  home: string;
  link: string;
}

/** Per-window agent symlink path on the remote. */
export function agentLinkPath(home: string, id: string): string {
  return `${home}/${REMOTE_DIR_NAME}/agent-${id}`;
}

/**
 * One-shot agent forward for the ssh session path. Repoints the window's
 * symlink at its own $SSH_AUTH_SOCK and reports the result after a nonce
 * marker. Runs as a foreground exec; stdout is the marker line + yes/empty
 * line, parseable with parseAgentForwardReady.
 */
export function agentForwardCommandOneshot(
  home: string,
  link: string,
): { command: string; marker: string } {
  const marker = `ZYAGENT-${crypto.randomBytes(8).toString("hex")}`;
  const script =
    `PATH="$2:$PATH"; export PATH; ` +
    `s=; if [ -n "$SSH_AUTH_SOCK" ] && ln -f -s "$SSH_AUTH_SOCK" "$1"; then s=yes; fi; ` +
    `printf "%s\n" "$3" "$s"`;
  return {
    command: `${remoteShPath(home)} -c ${shellQuote(script)} sh ${shellQuote(link)} ${shellQuote(remoteToolsDir(home))} ${shellQuote(marker)}`,
    marker,
  };
}

/**
 * Parse agent-forward output accumulated so far. Returns undefined until
 * the marker line and the line after it are complete, then whether the
 * symlink now points at a live forwarded agent. Anything before the marker
 * (shell-init noise) is ignored.
 */
export function parseAgentForwardReady(
  stdout: string,
  marker: string,
): boolean | undefined {
  const lines = stdout.split("\n");
  // The last element is an incomplete line (or "" after a trailing newline).
  for (let i = 0; i < lines.length - 2; i++) {
    if (lines[i].replace(/\r$/, "") === marker) {
      return lines[i + 1].replace(/\r$/, "") === "yes";
    }
  }
  return undefined;
}

/** Local path to the bundled busybox binary for a given arch. */
export function localBusyboxPath(extensionPath: string, arch: string): string {
  return path.join(extensionPath, "tools", "busybox", `bb-${arch}`);
}

// shellQuote lives in ./shellQuote (shared with the standalone bundles).
// Imported for local use and re-exported so existing importers don't change.
import { shellQuote } from "./shellQuote";
export { shellQuote };

/**
 * Run a command via the vendored busybox sh, with busybox tools at the
 * front of PATH. Use this for anything after bootstrap: gives a known
 * POSIX environment regardless of the remote's login shell or utilities.
 */
export async function bbExec(
  conn: ISshConnection,
  home: string,
  command: string,
): Promise<ExecResult> {
  const toolsDir = remoteToolsDir(home);
  const sh = remoteShPath(home);
  const wrapped = `export PATH=${shellQuote(toolsDir)}:$PATH; ${command}`;
  return conn.exec(`${sh} -c ${shellQuote(wrapped)}`);
}

/** Same as bbExec but streams stdin data into the command. */
export async function bbExecWithStdin(
  conn: ISshConnection,
  home: string,
  command: string,
  stdin: Buffer,
): Promise<ExecResult> {
  const toolsDir = remoteToolsDir(home);
  const sh = remoteShPath(home);
  const wrapped = `export PATH=${shellQuote(toolsDir)}:$PATH; ${command}`;
  return conn.execWithStdin(`${sh} -c ${shellQuote(wrapped)}`, stdin);
}

// --- Probe phase (single call, raw login shell) ---

export interface RemoteProbe {
  home: string;
  arch: string;
  busyboxPresent: boolean;
  installPresent: boolean;
}

/**
 * Single-call probe: HOME, arch, busybox presence, and whether the server
 * is already installed for the given commit.
 *
 * Output protocol: a per-invocation nonce marker line, then one field per
 * line (home, arch, busybox, installed). The parser anchors on the exact
 * nonce and ignores anything before it, so shell-init output (e.g. zsh
 * .zshenv echo lines, BASH_ENV scripts) can't corrupt the fields. A nonce
 * generated milliseconds ago on the client can't appear in rc noise.
 */
export async function probeRemote(
  conn: ISshConnection,
  serverDataFolderName: string,
  commit: string,
): Promise<RemoteProbe> {
  const marker = `ZYPROBE-${crypto.randomBytes(8).toString("hex")}`;

  // Probe script: detect HOME, arch, busybox (at current version), and existing
  // install in one call. Values are embedded directly (constants/hex, no user
  // input). The marker is passed as $1 so the script stays single-quote-free,
  // keeping the outer shellQuote clean (no nested quoting).
  //
  // Run under /bin/sh so the POSIX syntax runs regardless of the remote
  // login shell (e.g. fish, which rejects `=` assignment syntax).
  const script =
    `h=$(printenv HOME); ` +
    `a=$(uname -m); ` +
    `b=no; [ -x "$h/${REMOTE_DIR_NAME}/bin/sh" ] && [ "$(cat "$h/${REMOTE_DIR_NAME}/bin/.bb-version" 2>/dev/null)" = "${BUNDLED_BUSYBOX_VERSION}" ] && b=yes; ` +
    `i=no; [ -f "$h/${serverDataFolderName}/bin/${commit}/node" ] && i=yes; ` +
    `printf "%s\n" "$1"; ` +
    `printf "%s\n" "$h" "$a" "$b" "$i"`;

  const result = await conn.exec(`sh -c ${shellQuote(script)} sh ${shellQuote(marker)}`);
  if (result.exitCode !== 0) {
    throw new Error(
      `Remote probe failed (exit ${result.exitCode}): ${result.stderr || result.stdout.slice(0, 200)}`,
    );
  }

  const lines = result.stdout.split("\n").map((l) => l.replace(/\r$/, ""));
  const markerIdx = lines.indexOf(marker);
  if (markerIdx === -1) {
    throw new Error(
      `Remote probe: marker not found in output: ${result.stdout.slice(0, 200)}`,
    );
  }
  const fields = lines.slice(markerIdx + 1, markerIdx + 5);
  if (fields.length < 4) {
    throw new Error(
      `Remote probe: expected 4 fields after marker, got ${fields.length}: ${result.stdout.slice(0, 200)}`,
    );
  }

  const home = fields[0].trim();
  if (!home) {
    throw new Error("Remote HOME is empty; refusing to install into /tmp");
  }

  return {
    home,
    arch: normalizeArch(fields[1].trim()),
    busyboxPresent: fields[2].trim() === "yes",
    installPresent: fields[3].trim() === "yes",
  };
}

/** Map uname -m output to our arch identifier. */
export function normalizeArch(unameArch: string): string {
  const trimmed = unameArch.trim();
  switch (trimmed) {
    case "x86_64":
      return "x64";
    case "aarch64":
    case "arm64":
      return "arm64";
    default:
      throw new Error(`Unsupported remote architecture: "${trimmed}"`);
  }
}

// --- Bootstrap phase (cat, chmod, mkdir only) ---

/**
 * Install the vendored busybox on the remote in a single SSH call.
 *
 * The binary is streamed over stdin; `cat > bbPath` reads it, then the
 * && chain runs chmod, verify (catches noexec/corruption), and --install -s
 * (creates symlinks for all applets: sh, tar, gzip, mkdir, test, etc.).
 *
 * Prior implementation used 5 separate calls (mkdir, cat, chmod, verify,
 * install). Collapsing to 1 saves 4 SSH handshakes per first-connect.
 */
export async function bootstrapBusybox(
  conn: ISshConnection,
  home: string,
  arch: string,
  extensionPath: string,
  logger: Logger,
): Promise<void> {
  const toolsDir = remoteToolsDir(home);
  const bbPath = remoteBusyboxPath(home);

  const localPath = localBusyboxPath(extensionPath, arch);
  const busyboxBuf = fs.readFileSync(localPath);
  logger.info(`[busybox] read ${busyboxBuf.length} bytes from ${localPath}`);

  // Pass toolsDir as $1 and bbPath as $2 so the script stays
  // single-quote-free, keeping the outer shellQuote clean (no nested
  // quoting). Write to a temp path and mv -f atomically so upgrading an
  // in-use busybox binary never hits ETXTBSY.
  const script =
    `mkdir -p "$1" && ` +
    `cat > "$2.tmp.$$" && ` +
    `chmod +x "$2.tmp.$$" && ` +
    `"$2.tmp.$$" true && ` +
    `mv -f "$2.tmp.$$" "$2" && ` +
    `"$2" --install -s "$1" && ` +
    `printf "%s" "${BUNDLED_BUSYBOX_VERSION}" > "$1/.bb-version"`;

  logger.info(`[busybox] streaming binary + bootstrap in one call...`);
  const result = await conn.execWithStdin(
    `sh -c ${shellQuote(script)} sh ${shellQuote(toolsDir)} ${shellQuote(bbPath)}`,
    busyboxBuf,
  );
  if (result.exitCode !== 0) {
    throw new Error(
      `Bootstrap failed (exit ${result.exitCode}): ${result.stderr || result.stdout}`,
    );
  }

  logger.info(`[busybox] bootstrap complete`);
}
