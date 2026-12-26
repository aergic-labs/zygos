/*
 * Copyright (c) 2026 Aergic Labs, LLC
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, it, expect } from "vitest";
import {
  parseSshDestination,
  formatSshDestination,
  encodeAuthority,
  decodeAuthority,
  parseAuthority,
  validateSshDestination,
} from "../../src/ssh/destination";

describe("parseSshDestination", () => {
  it("parses user@host:port", () => {
    const d = parseSshDestination("user@10.0.0.1:2222");
    expect(d).toEqual({ host: "10.0.0.1", user: "user", port: 2222 });
  });

  it("parses host only", () => {
    const d = parseSshDestination("example.com");
    expect(d).toEqual({
      host: "example.com",
      user: undefined,
      port: undefined,
    });
  });

  it("parses user@host without port", () => {
    const d = parseSshDestination("admin@server");
    expect(d).toEqual({ host: "server", user: "admin", port: undefined });
  });

  it("parses host:port without user", () => {
    const d = parseSshDestination("example.com:2222");
    expect(d).toEqual({ host: "example.com", user: undefined, port: 2222 });
  });

  it("rejects empty string", () => {
    expect(() => parseSshDestination("")).toThrow();
  });

  it("rejects a host starting with a dash", () => {
    expect(() => parseSshDestination("-oProxyCommand=touch /tmp/x")).toThrow();
  });

  it("rejects a user starting with a dash", () => {
    expect(() => parseSshDestination("-oProxyCommand=x@host")).toThrow();
  });

  it("rejects whitespace and control characters in host", () => {
    expect(() => parseSshDestination("bad host")).toThrow();
    expect(() => parseSshDestination("ho\nst")).toThrow();
    expect(() => parseSshDestination("ho\x00st")).toThrow();
  });

  it("rejects an out-of-range port", () => {
    expect(() => parseSshDestination("host:0")).toThrow();
    expect(() => parseSshDestination("host:70000")).toThrow();
  });
});

describe("validateSshDestination", () => {
  it("accepts ordinary destinations", () => {
    expect(validateSshDestination({ host: "example.com" })).toEqual({
      host: "example.com",
    });
    expect(
      validateSshDestination({ host: "10.0.0.1", user: "dev", port: 2222 }),
    ).toEqual({ host: "10.0.0.1", user: "dev", port: 2222 });
    expect(validateSshDestination({ host: "::1" })).toEqual({ host: "::1" });
  });

  const bad: Array<[string, { host: string; user?: string; port?: number }]> = [
    ["empty host", { host: "" }],
    ["dash host", { host: "-oProxyCommand=x" }],
    ["dash user", { host: "h", user: "-x" }],
    ["empty user", { host: "h", user: "" }],
    ["space in host", { host: "a b" }],
    ["tab in user", { host: "h", user: "a\tb" }],
    ["newline in host", { host: "a\nb" }],
    ["port zero", { host: "h", port: 0 }],
    ["port too large", { host: "h", port: 65536 }],
    ["fractional port", { host: "h", port: 22.5 }],
    ["nan port", { host: "h", port: Number.NaN }],
  ];
  for (const [name, dest] of bad) {
    it(`rejects ${name}`, () => {
      expect(() => validateSshDestination(dest)).toThrow();
    });
  }
});

describe("formatSshDestination", () => {
  it("round-trips user@host:port", () => {
    const input = "user@10.0.0.1:2222";
    expect(formatSshDestination(parseSshDestination(input))).toBe(input);
  });

  it("omits missing parts", () => {
    expect(formatSshDestination({ host: "h" })).toBe("h");
    expect(formatSshDestination({ host: "h", user: "u" })).toBe("u@h");
    expect(formatSshDestination({ host: "h", port: 22 })).toBe("h:22");
  });
});

describe("authority encode/decode", () => {
  it("round-trips a full destination", () => {
    const dest = { host: "My-Host.UPPER", user: "myuser", port: 2222 };
    const authority = `ssh-remote+${encodeAuthority(dest)}`;
    expect(authority).not.toMatch(/[A-Z]/); // hex is lowercase, survives VS Code lowercasing

    const parsed = parseAuthority(authority);
    expect(parsed).not.toBeNull();
    const decoded = decodeAuthority(parsed!.payload);
    expect(decoded).toEqual(dest);
  });

  it("handles user-less, port-less destinations", () => {
    const dest = { host: "example.com" };
    const encoded = encodeAuthority(dest);
    const decoded = decodeAuthority(encoded);
    expect(decoded).toEqual(dest);
  });

  it("rejects an option-shaped host in a decoded authority", () => {
    const hex = Buffer.from(
      JSON.stringify({ hostName: "-oProxyCommand=touch /tmp/x" }),
      "utf-8",
    ).toString("hex");
    expect(() => decodeAuthority(hex)).toThrow();
  });

  it("rejects wrong field types in a decoded authority", () => {
    const enc = (v: unknown) =>
      Buffer.from(JSON.stringify(v), "utf-8").toString("hex");
    expect(() => decodeAuthority(enc({ hostName: 7 }))).toThrow();
    expect(() => decodeAuthority(enc({ hostName: "h", user: 7 }))).toThrow();
    expect(() => decodeAuthority(enc({ hostName: "h", port: "22" }))).toThrow();
  });

  it("parseAuthority returns null for non-ssh-remote authority", () => {
    expect(parseAuthority("wsl+Ubuntu")).not.toBeNull(); // has a +
    expect(parseAuthority("plainhost")).toBeNull(); // no +
  });

  it("rejects shell metacharacters in host and user (L8)", () => {
    for (const bad of ["host;id", "host`id`", "host$(id)", "host|cat", "host&id", "host$x", "host'a", 'host"a']) {
      expect(() => parseSshDestination(bad)).toThrow(/Invalid SSH host/);
      expect(() => parseSshDestination(`${bad}@example.com`)).toThrow(/Invalid SSH user/);
    }
    expect(() => parseSshDestination("host\\evil")).toThrow(/Invalid SSH host/);
    expect(() => parseSshDestination("host%h")).toThrow(/Invalid SSH host/);
    expect(() => parseSshDestination("user%r@example.com")).toThrow(/Invalid SSH user/);
  });

  it("allows Windows DOMAIN\\user and IPv6 zone IDs (L8)", () => {
    expect(parseSshDestination("CORP\\alice@example.com")).toEqual({
      user: "CORP\\alice",
      host: "example.com",
      port: undefined,
    });
    expect(parseSshDestination("[fe80::1%eth0]:2222")).toEqual({
      user: undefined,
      host: "[fe80::1%eth0]",
      port: 2222,
    });
  });
});
