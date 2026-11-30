/*
 * Copyright (c) 2026 Aergic Labs, LLC
 * SPDX-License-Identifier: AGPL-3.0-only
 */

/**
 * Authority prefixes zygos serves.
 *
 * `ssh-remote` is the default and keeps interop with the devcontainer
 * ecosystem. `zygos-remote` is the fallback for IDEs where another
 * extension already owns `ssh-remote` and cannot be disabled.
 *
 * The prefix is chosen once at activation (see `chooseAuthorityPrefix`)
 * and every authority zygos builds goes through `buildAuthority`, so the
 * choice lives in one place.
 */

import { encodeAuthority, type SshDestination } from "./destination";

export const SSH_REMOTE = "ssh-remote";
export const ZYGOS_REMOTE = "zygos-remote";

/** Both prefixes zygos registers and accepts, in preference order. */
export const ZYGOS_PREFIXES = [SSH_REMOTE, ZYGOS_REMOTE] as const;

let chosenPrefix: string = SSH_REMOTE;

/** Set the prefix used for new windows. Called once at activation. */
export function setAuthorityPrefix(prefix: string): void {
  chosenPrefix = prefix;
}

/** The prefix used for new windows. */
export function getAuthorityPrefix(): string {
  return chosenPrefix;
}

/** Build a full authority for a destination using the chosen prefix. */
export function buildAuthority(dest: SshDestination): string {
  return `${chosenPrefix}+${encodeAuthority(dest)}`;
}

/** True when `name` is one of the schemes zygos serves (no payload). */
export function isZygosScheme(name: string | undefined): boolean {
  return name === SSH_REMOTE || name === ZYGOS_REMOTE;
}

/** True when `authority` is a full zygos authority (`<prefix>+<hex>`). */
export function isZygosAuthority(authority: string): boolean {
  return ZYGOS_PREFIXES.some((p) => authority.startsWith(`${p}+`));
}

/** The prefix of a full authority, or undefined if it is not zygos's. */
export function authorityPrefix(authority: string): string | undefined {
  return ZYGOS_PREFIXES.find((p) => authority.startsWith(`${p}+`));
}

/**
 * The scheme zygos must register in the current window.
 *
 * - A plain SSH window: the window's own scheme (`ssh-remote` or
 *   `zygos-remote`).
 * - A devcontainer window: the chained parent's scheme, taken from the
 *   authority after `@`.
 * - Anything else: `ssh-remote`.
 */
export function currentResolverScheme(
  remoteName: string | undefined,
  remoteAuthority: string | undefined,
): string {
  if (isZygosScheme(remoteName)) return remoteName as string;
  if (remoteAuthority) {
    const at = remoteAuthority.indexOf("@");
    if (at !== -1) {
      const parent = remoteAuthority.substring(at + 1);
      const plus = parent.indexOf("+");
      if (plus !== -1) return parent.substring(0, plus);
    }
  }
  return SSH_REMOTE;
}
