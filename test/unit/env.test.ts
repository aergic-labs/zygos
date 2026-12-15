/*
 * Copyright (c) 2026 Aergic Labs, LLC
 * SPDX-License-Identifier: AGPL-3.0-only
 */

/**
 * `vscode.env.remoteAuthority` sits behind the `resolvers` proposal and
 * throws until the argv.json patch has run and the window reloaded. Every
 * read goes through safeRemoteAuthority so activation cannot abort first.
 */

import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { safeRemoteAuthority } from "../../src/common/env";

const srcDir = path.join(__dirname, "..", "..", "src");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.name.endsWith(".ts")) out.push(full);
  }
  return out;
}

function withEnvRemoteAuthority<T>(
  descriptor: PropertyDescriptor | undefined,
  fn: () => T,
): T {
  const env = vscode.env as unknown as Record<string, unknown>;
  if (descriptor) Object.defineProperty(env, "remoteAuthority", descriptor);
  try {
    return fn();
  } finally {
    delete env.remoteAuthority;
  }
}

describe("safeRemoteAuthority", () => {
  it("returns the authority when it is readable", () => {
    const value = withEnvRemoteAuthority(
      { value: "ssh-remote+abc", configurable: true, writable: true },
      () => safeRemoteAuthority(),
    );
    expect(value).toBe("ssh-remote+abc");
  });

  it("returns undefined when the property is absent", () => {
    const value = withEnvRemoteAuthority(undefined, () => safeRemoteAuthority());
    expect(value).toBeUndefined();
  });

  it("returns undefined when the property throws (proposal not granted)", () => {
    const value = withEnvRemoteAuthority(
      {
        get() {
          throw new Error("CANNOT use API proposal: resolvers");
        },
        configurable: true,
      },
      () => safeRemoteAuthority(),
    );
    expect(value).toBeUndefined();
  });
});

describe("env reads", () => {
  it("no file outside src/common/env.ts reads remoteAuthority off env", () => {
    const offenders: string[] = [];
    for (const file of walk(srcDir)) {
      const rel = path.relative(srcDir, file).replace(/\\/g, "/");
      if (rel === "common/env.ts") continue;
      const text = fs.readFileSync(file, "utf-8");
      if (text.includes(".remoteAuthority")) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
  });
});
