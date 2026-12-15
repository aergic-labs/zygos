/*
 * Copyright (c) 2026 Aergic Labs, LLC
 * SPDX-License-Identifier: AGPL-3.0-only
 */

/**
 * Guarded reads of vscode.env properties that sit behind API proposals.
 *
 * `vscode.env.remoteAuthority` belongs to the `resolvers` proposal. On a
 * fresh install argv.json lacks our extension, so the property throws until
 * the argv patch lands and the window reloads. Activation must not abort
 * before that patch runs.
 */

import * as vscode from "vscode";

export function safeRemoteAuthority(): string | undefined {
  try {
    const authority = (vscode.env as { remoteAuthority?: unknown })
      .remoteAuthority;
    return typeof authority === "string" ? authority : undefined;
  } catch {
    return undefined;
  }
}
