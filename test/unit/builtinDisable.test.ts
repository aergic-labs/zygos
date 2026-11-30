/*
 * Copyright (c) 2026 Aergic Labs, LLC
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, it, expect, beforeEach } from "vitest";
import {
  chooseAuthorityPrefix,
  clearConflict,
  findConflictingExtensions,
  reportConflict,
  showConflictInfo,
  CONFLICT_CONTEXT_KEY,
} from "../../src/builtin-disable";
import {
  executedCommands,
  installedExtensions,
  resetExecutedCommands,
  resetInstalledExtensions,
  resetOutputChannels,
  setNextErrorMessageChoice,
  getOutputChannels,
} from "../__mocks__/vscode";
import type { PlatformAdapter } from "../../src/platform/types";
import { Logger } from "../../src/common/logger";

function makePlatform(
  byPrefix: Record<string, string[]> = {},
): PlatformAdapter {
  return {
    name: "TestIDE",
    dataFolderName: ".test-ide",
    serverDataFolderName: ".test-server",
    serverApplicationName: "test-server",
    getServerDownloadUrl: () => ({ url: "https://example.com", type: "auto" }),
    getConflictingExtensionIds: (prefix: string) => byPrefix[prefix] ?? [],
  } as unknown as PlatformAdapter;
}

describe("builtin-disable", () => {
  let logger: Logger;

  beforeEach(() => {
    resetExecutedCommands();
    resetInstalledExtensions();
    resetOutputChannels();
    setNextErrorMessageChoice(undefined);
    logger = new Logger("Zygos");
  });

  it("findConflictingExtensions returns only installed candidates", () => {
    installedExtensions.push({ id: "ms-vscode.remote-ssh", extensionPath: "/x" });
    const found = findConflictingExtensions(
      makePlatform({ "ssh-remote": ["ms-vscode.remote-ssh", "other.ssh"] }),
      logger,
      "ssh-remote",
    );
    expect(found).toEqual(["ms-vscode.remote-ssh"]);
  });

  it("findConflictingExtensions is empty when the platform lists none", () => {
    expect(
      findConflictingExtensions(makePlatform(), logger, "ssh-remote"),
    ).toEqual([]);
  });

  it("chooses ssh-remote and registers both when both are free", () => {
    const choice = chooseAuthorityPrefix(makePlatform(), logger);
    expect(choice).toEqual({
      prefix: "ssh-remote",
      conflictIds: [],
      registerPrefixes: ["ssh-remote", "zygos-remote"],
    });
  });

  it("registers only ssh-remote when zygos-remote is taken", () => {
    installedExtensions.push({ id: "other.zygos", extensionPath: "/y" });
    const choice = chooseAuthorityPrefix(
      makePlatform({ "zygos-remote": ["other.zygos"] }),
      logger,
    );
    expect(choice).toEqual({
      prefix: "ssh-remote",
      conflictIds: [],
      registerPrefixes: ["ssh-remote"],
    });
  });

  it("falls back to zygos-remote and registers only it when ssh-remote is taken", () => {
    installedExtensions.push({ id: "ms-vscode.remote-ssh", extensionPath: "/x" });
    const choice = chooseAuthorityPrefix(
      makePlatform({ "ssh-remote": ["ms-vscode.remote-ssh"] }),
      logger,
    );
    expect(choice).toEqual({
      prefix: "zygos-remote",
      conflictIds: [],
      registerPrefixes: ["zygos-remote"],
    });
  });

  it("reports a conflict and registers nothing when both are taken", () => {
    installedExtensions.push(
      { id: "ms-vscode.remote-ssh", extensionPath: "/x" },
      { id: "other.zygos", extensionPath: "/y" },
    );
    const choice = chooseAuthorityPrefix(
      makePlatform({
        "ssh-remote": ["ms-vscode.remote-ssh"],
        "zygos-remote": ["other.zygos"],
      }),
      logger,
    );
    expect(choice.prefix).toBe("ssh-remote");
    expect(choice.conflictIds).toEqual(["ms-vscode.remote-ssh", "other.zygos"]);
    expect(choice.registerPrefixes).toEqual([]);
  });

  it("clearConflict sets the context key false", async () => {
    await clearConflict();
    expect(executedCommands).toContainEqual({
      command: "setContext",
      args: [CONFLICT_CONTEXT_KEY, false],
    });
  });

  it("reportConflict sets the context key true and shows the popup", async () => {
    installedExtensions.push({ id: "ms-vscode.remote-ssh", extensionPath: "/x" });
    await reportConflict(["ms-vscode.remote-ssh"], logger);
    expect(executedCommands).toContainEqual({
      command: "setContext",
      args: [CONFLICT_CONTEXT_KEY, true],
    });
  });

  it("writes details to the log when the user asks", async () => {
    installedExtensions.push({
      id: "ms-vscode.remote-ssh",
      extensionPath: "/ext/remote-ssh",
      packageJSON: {
        displayName: "Remote - SSH",
        version: "0.1.0",
        publisher: "ms-vscode",
      },
    });
    setNextErrorMessageChoice("Show Details");

    showConflictInfo(["ms-vscode.remote-ssh"], logger);
    await Promise.resolve();
    await Promise.resolve();

    const lines = getOutputChannels()[0].lines;
    const text = lines.join("\n");
    expect(text).toContain("SSH Resolver Conflict");
    expect(text).toContain("Name: Remote - SSH");
    expect(text).toContain("Version: 0.1.0");
    expect(text).toContain("Path: /ext/remote-ssh");
  });

  it("notes an extension missing from the API", async () => {
    setNextErrorMessageChoice("Show Details");
    showConflictInfo(["ghost.ext"], logger);
    await Promise.resolve();
    await Promise.resolve();
    expect(getOutputChannels()[0].lines.join("\n")).toContain(
      "ghost.ext (not found in extension API)",
    );
  });
});
