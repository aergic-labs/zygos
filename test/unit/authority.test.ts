/*
 * Copyright (c) 2026 Aergic Labs, LLC
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, it, expect, beforeEach } from "vitest";
import {
  authorityPrefix,
  buildAuthority,
  currentResolverScheme,
  getAuthorityPrefix,
  isZygosAuthority,
  isZygosScheme,
  setAuthorityPrefix,
  SSH_REMOTE,
  ZYGOS_PREFIXES,
  ZYGOS_REMOTE,
} from "../../src/ssh/authority";

describe("authority", () => {
  beforeEach(() => {
    setAuthorityPrefix(SSH_REMOTE);
  });

  it("defaults to ssh-remote", () => {
    expect(getAuthorityPrefix()).toBe(SSH_REMOTE);
  });

  it("builds an authority with the chosen prefix", () => {
    expect(buildAuthority({ host: "example.com" })).toMatch(/^ssh-remote\+/);
    setAuthorityPrefix(ZYGOS_REMOTE);
    expect(buildAuthority({ host: "example.com" })).toMatch(/^zygos-remote\+/);
  });

  it("round-trips the destination through the payload", () => {
    const authority = buildAuthority({ host: "example.com", user: "u", port: 22 });
    const prefix = authorityPrefix(authority);
    expect(prefix).toBe(SSH_REMOTE);
    const hex = authority.substring(prefix!.length + 1);
    const decoded = JSON.parse(Buffer.from(hex, "hex").toString("utf-8"));
    expect(decoded).toEqual({ hostName: "example.com", user: "u", port: 22 });
  });

  it("recognizes both schemes", () => {
    expect(isZygosScheme(SSH_REMOTE)).toBe(true);
    expect(isZygosScheme(ZYGOS_REMOTE)).toBe(true);
    expect(isZygosScheme("artizo-container")).toBe(false);
    expect(isZygosScheme(undefined)).toBe(false);
  });

  it("recognizes both authority prefixes", () => {
    expect(isZygosAuthority("ssh-remote+abc")).toBe(true);
    expect(isZygosAuthority("zygos-remote+abc")).toBe(true);
    expect(isZygosAuthority("artizo-container+abc")).toBe(false);
    expect(isZygosAuthority("ssh-remote")).toBe(false);
  });

  it("extracts the prefix", () => {
    expect(authorityPrefix("ssh-remote+abc")).toBe(SSH_REMOTE);
    expect(authorityPrefix("zygos-remote+abc")).toBe(ZYGOS_REMOTE);
    expect(authorityPrefix("other+abc")).toBeUndefined();
  });

  it("lists both prefixes in preference order", () => {
    expect(ZYGOS_PREFIXES).toEqual([SSH_REMOTE, ZYGOS_REMOTE]);
  });
});

describe("currentResolverScheme", () => {
  it("uses the window's own scheme for a plain SSH window", () => {
    expect(currentResolverScheme("ssh-remote", "ssh-remote+abc")).toBe(
      SSH_REMOTE,
    );
    expect(currentResolverScheme("zygos-remote", "zygos-remote+abc")).toBe(
      ZYGOS_REMOTE,
    );
  });

  it("uses the chained parent's scheme for a devcontainer window", () => {
    expect(
      currentResolverScheme(
        "artizo-container",
        "artizo-container+abc@zygos-remote+def",
      ),
    ).toBe(ZYGOS_REMOTE);
    expect(
      currentResolverScheme(
        "artizo-container",
        "artizo-container+abc@ssh-remote+def",
      ),
    ).toBe(SSH_REMOTE);
  });

  it("falls back to ssh-remote", () => {
    expect(currentResolverScheme(undefined, undefined)).toBe(SSH_REMOTE);
    expect(currentResolverScheme("wsl", "wsl+abc")).toBe(SSH_REMOTE);
  });
});
