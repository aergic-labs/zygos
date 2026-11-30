/*
 * Copyright (c) 2026 Aergic Labs, LLC
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as vscode from "vscode";
import type { PlatformAdapter } from "../platform/types";
import type { Logger } from "../common/logger";
import { SSH_REMOTE, ZYGOS_REMOTE } from "../ssh/authority";

/**
 * Detect conflicting SSH-remote extensions and pick the authority prefix
 * zygos uses.
 *
 * No globalState, no settings.json writing, no auto-disable.
 * The source of truth is always "is there an extension declaring
 * onResolveRemoteAuthority:<prefix> right now?".
 *
 * zygos serves two prefixes: `ssh-remote` (default) and `zygos-remote`
 * (fallback). At activation it uses `ssh-remote` if free, else
 * `zygos-remote` if free. Only when both are taken does it report a
 * conflict:
 *   - Sets `zygos.conflict = true` context key (hides all zygos
 *     commands except zygos.showConflictInfo)
 *   - Shows a popup naming the conflicting extension(s) with a
 *     "Show Details" button that writes a full explanation to the
 *     output channel
 *   - Does NOT register the resolver
 *
 * The user must disable/uninstall the conflicting extension manually.
 */

/** Context key set when a conflict is detected. */
export const CONFLICT_CONTEXT_KEY = "zygos.conflict";

/** Result of picking the authority prefix for new windows. */
export interface AuthorityChoice {
  /** Prefix to use for new windows. */
  prefix: string;
  /** Conflicting extension IDs. Non-empty only when both prefixes are taken. */
  conflictIds: string[];
  /** Prefixes to register the resolver for. Only the free ones. */
  registerPrefixes: string[];
}

/**
 * Pick the authority prefix for new windows and the prefixes to register.
 * Synchronous: the tree view registers before any async work and must build
 * the right authorities from its first render.
 *
 * 1. `ssh-remote` free -> use it. Register `ssh-remote`, plus `zygos-remote`
 *    if that is free too.
 * 2. `ssh-remote` taken, `zygos-remote` free -> use `zygos-remote`. Register
 *    only `zygos-remote`; registering a taken prefix would race its owner.
 * 3. Both taken -> keep `ssh-remote` and report the conflict. Register none.
 */
export function chooseAuthorityPrefix(
  platform: PlatformAdapter,
  logger: Logger,
): AuthorityChoice {
  const sshIds = findConflictingExtensions(platform, logger, SSH_REMOTE);
  const zygosIds = findConflictingExtensions(platform, logger, ZYGOS_REMOTE);
  const sshFree = sshIds.length === 0;
  const zygosFree = zygosIds.length === 0;

  if (sshFree) {
    logger.info("[conflict] ssh-remote is free");
    return {
      prefix: SSH_REMOTE,
      conflictIds: [],
      registerPrefixes: zygosFree ? [SSH_REMOTE, ZYGOS_REMOTE] : [SSH_REMOTE],
    };
  }
  if (zygosFree) {
    logger.info(
      `[conflict] ssh-remote taken by ${sshIds.join(", ")}; using zygos-remote`,
    );
    return {
      prefix: ZYGOS_REMOTE,
      conflictIds: [],
      registerPrefixes: [ZYGOS_REMOTE],
    };
  }
  const ids = [...new Set([...sshIds, ...zygosIds])];
  logger.info(`[conflict] both prefixes taken: ${ids.join(", ")}`);
  return { prefix: SSH_REMOTE, conflictIds: ids, registerPrefixes: [] };
}

/**
 * Set the conflict context key and show the popup. Call only when
 * `chooseAuthorityPrefix` returned a non-empty `conflictIds`.
 */
export async function reportConflict(
  conflictIds: string[],
  logger: Logger,
): Promise<void> {
  await vscode.commands.executeCommand(
    "setContext",
    CONFLICT_CONTEXT_KEY,
    true,
  );
  showConflictPopup(conflictIds, logger);
}

/** Clear the conflict context key when no conflict was found. */
export async function clearConflict(): Promise<void> {
  await vscode.commands.executeCommand(
    "setContext",
    CONFLICT_CONTEXT_KEY,
    false,
  );
}

/**
 * Command handler: shows the conflict info popup again.
 * Used when the user runs the one visible command during a conflict.
 */
export function showConflictInfo(conflictIds: string[], logger: Logger): void {
  showConflictPopup(conflictIds, logger);
}

function showConflictPopup(ids: string[], logger: Logger): void {
  const list = ids.join(", ");
  const btn = "Show Details";
  void vscode.window
    .showErrorMessage(
      `Zygos cannot run while ${list} is active. Disable or uninstall it, then reload.`,
      btn,
    )
    .then((choice) => {
      if (choice === btn) {
        writeConflictDetails(ids, logger);
      }
    });
}

function writeConflictDetails(ids: string[], logger: Logger): void {
  const list = ids.join(", ");
  const lines = [
    "Zygos Remote SSH - SSH Resolver Conflict",
    "========================================",
    "",
    `Conflicting extension(s): ${list}`,
    "",
    "Zygos registers resolvers for 'ssh-remote' and 'zygos-remote'. The",
    "extension(s) above also claim both, so there is no free authority for",
    "Zygos to use. VS Code only allows one resolver per authority - the",
    "first to activate wins, the rest are silently ignored.",
    "",
    "On some forks (e.g. Trae), the built-in SSH extension activates first",
    "and is protected - it cannot be disabled via settings or the UI.",
    "",
    "To resolve:",
    "  1. Extensions panel (Ctrl+Shift+X)",
    `  2. Search for: ${ids[0]}`,
    "     If not found, try: @builtin ${ids[0]}",
    "  3. Right-click -> Disable (or Uninstall)",
    "  4. Reload (Ctrl+Shift+P -> Developer: Reload Window)",
    "",
    "If the conflicting extension is a protected built-in (e.g. Trae),",
    "Zygos cannot function on this IDE. Use a different fork, or wait for",
    "the IDE to remove the protected status.",
    "",
    "Details:",
  ];

  for (const id of ids) {
    const ext = vscode.extensions.getExtension(id);
    if (ext) {
      const pj = ext.packageJSON as Record<string, unknown> | undefined;
      const name = (pj?.displayName as string) ?? (pj?.name as string) ?? id;
      const version = (pj?.version as string) ?? "unknown";
      const publisher = (pj?.publisher as string) ?? "unknown";
      lines.push(
        `  - ${id}`,
        `    Name: ${name}`,
        `    Publisher: ${publisher}`,
        `    Version: ${version}`,
        `    Path: ${ext.extensionPath}`,
      );
    } else {
      lines.push(`  - ${id} (not found in extension API)`);
    }
  }

  logger.showLines(lines);
}

/**
 * Find extensions that declare `onResolveRemoteAuthority:<prefix>` in
 * their activationEvents and are currently installed.
 */
export function findConflictingExtensions(
  platform: PlatformAdapter,
  logger: Logger,
  prefix: string,
): string[] {
  const ids = platform.getConflictingExtensionIds?.(prefix) ?? [];
  if (ids.length === 0) {
    logger.info(`[conflict] getConflictingExtensionIds(${prefix}) returned none`);
    return [];
  }

  const present = ids.filter((id) => !!vscode.extensions.getExtension(id));
  logger.info(
    `[conflict] ${prefix} candidates=${ids.join(",")} present=${present.join(",")}`,
  );
  return present;
}
