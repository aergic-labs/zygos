/*
 * Copyright (c) 2026 Aergic Labs, LLC
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import * as os from "node:os";

const fsMock = vi.hoisted(() => ({
  mkdtempSync: vi.fn(),
  chmodSync: vi.fn(),
  lstatSync: vi.fn(),
  rmSync: vi.fn(),
}));

vi.mock("node:fs", async () => {
  const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
  return { ...actual, ...fsMock };
});

beforeEach(() => {
  fsMock.mkdtempSync.mockReset();
  fsMock.chmodSync.mockReset();
  fsMock.lstatSync.mockReset();
  fsMock.rmSync.mockReset();
  fsMock.lstatSync.mockReturnValue({
    isDirectory: () => true,
    isSymbolicLink: () => false,
  });
  vi.resetModules();
});

async function load() {
  return import("../../src/common/temp.js");
}

describe("socketDirPrefix", () => {
  it("is the OS temp dir on win32 (named pipes)", async () => {
    const { socketDirPrefix } = await load();
    expect(socketDirPrefix("win32")).toBe(os.tmpdir());
  });

  it("is a short literal /tmp prefix on POSIX", async () => {
    const { socketDirPrefix } = await load();
    expect(socketDirPrefix("linux")).toBe("/tmp/zygos-");
    expect(socketDirPrefix("darwin")).toBe("/tmp/zygos-");
  });
});

describe("socketDir", () => {
  it("creates one random directory per process and reuses it", async () => {
    fsMock.mkdtempSync.mockReturnValue("/tmp/zygos-a1b2c3");
    const { socketDir } = await load();

    expect(socketDir("linux")).toBe("/tmp/zygos-a1b2c3");
    expect(socketDir("linux")).toBe("/tmp/zygos-a1b2c3");
    expect(fsMock.mkdtempSync).toHaveBeenCalledTimes(1);
    expect(fsMock.mkdtempSync).toHaveBeenCalledWith("/tmp/zygos-");
    expect(fsMock.chmodSync).toHaveBeenCalledWith("/tmp/zygos-a1b2c3", 0o700);
  });

  it("does not create anything on win32", async () => {
    const { socketDir } = await load();
    expect(socketDir("win32")).toBe(os.tmpdir());
    expect(fsMock.mkdtempSync).not.toHaveBeenCalled();
  });

  it("keeps the full socket path under the sun_path limit", async () => {
    fsMock.mkdtempSync.mockReturnValue("/tmp/zygos-a1b2c3");
    const { socketDir } = await load();
    const sock = `${socketDir("darwin")}/aergic-ssh-session-${"a".repeat(32)}.sock`;
    expect(sock.length).toBeLessThan(104);
  });
});

describe("disposeSocketDir", () => {
  it("removes the directory it created", async () => {
    fsMock.mkdtempSync.mockReturnValue("/tmp/zygos-a1b2c3");
    const { socketDir, disposeSocketDir } = await load();
    socketDir("linux");
    disposeSocketDir();
    expect(fsMock.rmSync).toHaveBeenCalledWith("/tmp/zygos-a1b2c3", {
      recursive: true,
      force: true,
    });
  });

  it("refuses a path outside the /tmp/zygos- prefix", async () => {
    fsMock.mkdtempSync.mockReturnValue("/var/tmp/zygos-a1b2c3");
    const { socketDir, disposeSocketDir } = await load();
    socketDir("linux");
    disposeSocketDir();
    expect(fsMock.rmSync).not.toHaveBeenCalled();
  });

  it("refuses a symlink", async () => {
    fsMock.mkdtempSync.mockReturnValue("/tmp/zygos-a1b2c3");
    fsMock.lstatSync.mockReturnValue({
      isDirectory: () => false,
      isSymbolicLink: () => true,
    });
    const { socketDir, disposeSocketDir } = await load();
    socketDir("linux");
    disposeSocketDir();
    expect(fsMock.rmSync).not.toHaveBeenCalled();
  });

  it("is a no-op when nothing was created", async () => {
    const { disposeSocketDir } = await load();
    disposeSocketDir();
    expect(fsMock.rmSync).not.toHaveBeenCalled();
  });
});

/** Run fn with process.getuid pinned to `uid`. */
function withUid<T>(uid: number, fn: () => T): T {
  const desc = Object.getOwnPropertyDescriptor(process, "getuid");
  Object.defineProperty(process, "getuid", {
    value: () => uid,
    configurable: true,
  });
  try {
    return fn();
  } finally {
    if (desc) Object.defineProperty(process, "getuid", desc);
    else delete (process as unknown as { getuid?: unknown }).getuid;
  }
}

describe("createPrivateSocketDir", () => {
  it("creates a fresh 0700 dir per call (not cached)", async () => {
    fsMock.mkdtempSync
      .mockReturnValueOnce("/tmp/zygos-111")
      .mockReturnValueOnce("/tmp/zygos-222");
    const { createPrivateSocketDir } = await load();

    expect(createPrivateSocketDir("linux")).toBe("/tmp/zygos-111");
    expect(createPrivateSocketDir("linux")).toBe("/tmp/zygos-222");
    expect(fsMock.chmodSync).toHaveBeenCalledWith("/tmp/zygos-111", 0o700);
    expect(fsMock.chmodSync).toHaveBeenCalledWith("/tmp/zygos-222", 0o700);
  });

  it("creates nothing on win32 (named pipes)", async () => {
    const { createPrivateSocketDir } = await load();
    expect(createPrivateSocketDir("win32")).toBe(os.tmpdir());
    expect(fsMock.mkdtempSync).not.toHaveBeenCalled();
  });
});

describe("isPrivateSocketDir", () => {
  const dir = "/tmp/zygos-abc";

  it("accepts a real 0700 dir owned by us", async () => {
    fsMock.lstatSync.mockReturnValue({
      isDirectory: () => true,
      isSymbolicLink: () => false,
      mode: 0o40700,
      uid: 1000,
    });
    const { isPrivateSocketDir } = await load();
    expect(withUid(1000, () => isPrivateSocketDir(dir, "linux"))).toBe(true);
  });

  it("rejects a group- or world-accessible dir", async () => {
    fsMock.lstatSync.mockReturnValue({
      isDirectory: () => true,
      isSymbolicLink: () => false,
      mode: 0o40755,
      uid: 1000,
    });
    const { isPrivateSocketDir } = await load();
    expect(withUid(1000, () => isPrivateSocketDir(dir, "linux"))).toBe(false);
  });

  it("rejects a dir owned by another user", async () => {
    fsMock.lstatSync.mockReturnValue({
      isDirectory: () => true,
      isSymbolicLink: () => false,
      mode: 0o40700,
      uid: 999,
    });
    const { isPrivateSocketDir } = await load();
    expect(withUid(1000, () => isPrivateSocketDir(dir, "linux"))).toBe(false);
  });

  it("rejects a symlink or a non-directory", async () => {
    const { isPrivateSocketDir } = await load();
    fsMock.lstatSync.mockReturnValue({
      isDirectory: () => false,
      isSymbolicLink: () => true,
      mode: 0o40700,
      uid: 1000,
    });
    expect(withUid(1000, () => isPrivateSocketDir(dir, "linux"))).toBe(false);
    fsMock.lstatSync.mockReturnValue({
      isDirectory: () => false,
      isSymbolicLink: () => false,
      mode: 0o100700,
      uid: 1000,
    });
    expect(withUid(1000, () => isPrivateSocketDir(dir, "linux"))).toBe(false);
  });

  it("rejects a missing path", async () => {
    fsMock.lstatSync.mockImplementation(() => {
      throw new Error("ENOENT");
    });
    const { isPrivateSocketDir } = await load();
    expect(withUid(1000, () => isPrivateSocketDir(dir, "linux"))).toBe(false);
  });

  it("is always true on win32 (named pipes)", async () => {
    const { isPrivateSocketDir } = await load();
    expect(isPrivateSocketDir("whatever", "win32")).toBe(true);
  });
});

describe("removeSocketDir", () => {
  it("removes a dir under the /tmp/zygos- prefix", async () => {
    const { removeSocketDir } = await load();
    removeSocketDir("/tmp/zygos-abc");
    expect(fsMock.rmSync).toHaveBeenCalledWith("/tmp/zygos-abc", {
      recursive: true,
      force: true,
    });
  });

  it("refuses a path outside the prefix", async () => {
    const { removeSocketDir } = await load();
    removeSocketDir("/var/tmp/zygos-abc");
    expect(fsMock.rmSync).not.toHaveBeenCalled();
  });

  it("refuses a symlink", async () => {
    fsMock.lstatSync.mockReturnValue({
      isDirectory: () => true,
      isSymbolicLink: () => true,
    });
    const { removeSocketDir } = await load();
    removeSocketDir("/tmp/zygos-abc");
    expect(fsMock.rmSync).not.toHaveBeenCalled();
  });
});