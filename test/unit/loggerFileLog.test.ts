/*
 * Copyright (c) 2026 Aergic Labs, LLC
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as os from "node:os";
import * as path from "node:path";

const fsMock = vi.hoisted(() => ({
  mkdirSync: vi.fn(),
  appendFileSync: vi.fn(),
}));

vi.mock("node:fs", async () => {
  const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
  return { ...actual, ...fsMock };
});

import { Logger } from "../../src/common/logger";
import { resetConfig, resetOutputChannels, setConfig } from "../__mocks__/vscode";

const LOCAL = path.join(path.sep, "Users", "u", "AppData", "Local");
const XDG_STATE = path.join(os.tmpdir(), "zygos-xdg-state-test");
const savedLocalAppData = process.env.LOCALAPPDATA;
const savedXdgStateHome = process.env.XDG_STATE_HOME;

/** The state dir appDirs picks on this platform. */
function expectedStateDir(): string {
  if (process.platform === "win32") return path.join(LOCAL, "zygos");
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "zygos");
  }
  return path.join(XDG_STATE, "zygos");
}

beforeEach(() => {
  fsMock.mkdirSync.mockReset();
  fsMock.appendFileSync.mockReset();
  resetConfig();
  resetOutputChannels();
  if (process.platform === "win32") process.env.LOCALAPPDATA = LOCAL;
  else process.env.XDG_STATE_HOME = XDG_STATE;
});

afterEach(() => {
  if (savedLocalAppData === undefined) delete process.env.LOCALAPPDATA;
  else process.env.LOCALAPPDATA = savedLocalAppData;
  if (savedXdgStateHome === undefined) delete process.env.XDG_STATE_HOME;
  else process.env.XDG_STATE_HOME = savedXdgStateHome;
});

describe("Logger file logging", () => {
  it("creates nothing when file logging is off", () => {
    const logger = new Logger("Zygos");
    logger.info("hello");
    expect(fsMock.mkdirSync).not.toHaveBeenCalled();
    expect(fsMock.appendFileSync).not.toHaveBeenCalled();
  });

  it("creates the directory on the first write, not at construction", () => {
    setConfig("zygos.fileLog", true);
    const logger = new Logger("Zygos");
    expect(fsMock.mkdirSync).not.toHaveBeenCalled();

    logger.info("first");
    expect(fsMock.mkdirSync).toHaveBeenCalledTimes(1);
    expect(fsMock.mkdirSync).toHaveBeenCalledWith(
      expectedStateDir(),
      { recursive: true, mode: 0o700 },
    );

    logger.info("second");
    expect(fsMock.mkdirSync).toHaveBeenCalledTimes(1);
    expect(fsMock.appendFileSync).toHaveBeenCalledTimes(2);
    expect(fsMock.appendFileSync).toHaveBeenCalledWith(
      expect.stringContaining("zygos.log"),
      expect.stringContaining("first"),
      { mode: 0o600 },
    );
  });
});