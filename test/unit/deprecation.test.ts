/*
 * Copyright (c) 2026 Aergic Labs, LLC
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const {
  mockGetExtension,
  mockShowWarning,
  mockShowInfo,
  mockExecuteCommand,
} = vi.hoisted(() => ({
  mockGetExtension: vi.fn(),
  mockShowWarning: vi.fn(),
  mockShowInfo: vi.fn(),
  mockExecuteCommand: vi.fn(),
}));

vi.mock("vscode", () => ({
  extensions: { getExtension: mockGetExtension },
  window: {
    showWarningMessage: mockShowWarning,
    showInformationMessage: mockShowInfo,
  },
  commands: { executeCommand: mockExecuteCommand },
}));

import type * as vscode from "vscode";
import {
  showDeprecationNotice,
  recommendReplacementId,
  REPLACEMENT_LABEL,
} from "../../src/lifecycle/deprecation";

const KIRO_ID = "aergic.zygos-kiro";
const VSCODIUM_ID = "aergic.zygos-vscodium";
const DISMISS_KEY = `zygos.deprecation.dismissed.${KIRO_ID}`;
const SNOOZE_KEY = `zygos.deprecation.snoozeUntil.${KIRO_ID}`;
const FIVE_DAYS_MS = 5 * 24 * 60 * 60 * 1000;

/** Minimal ExtensionContext stub. `stored` seeds globalState. */
function makeContext(
  selfId: string,
  stored: Record<string, unknown> = {},
): vscode.ExtensionContext {
  return {
    extension: { id: selfId },
    globalState: {
      get: vi.fn((key: string, def?: unknown) =>
        key in stored ? stored[key] : def,
      ),
      update: vi.fn().mockResolvedValue(undefined),
    },
  } as unknown as vscode.ExtensionContext;
}

/** Let the fire-and-forget toast `.then()` run. */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetExtension.mockReturnValue(undefined);
  mockShowWarning.mockResolvedValue(undefined);
  mockShowInfo.mockResolvedValue(undefined);
  mockExecuteCommand.mockResolvedValue(undefined);
});

describe("recommendReplacementId", () => {
  it("always returns the vscodium build", () => {
    expect(recommendReplacementId()).toBe(VSCODIUM_ID);
  });
});

describe("detection is by VSIX id, not IDE", () => {
  it("treats the kiro build as deprecated regardless of the running IDE", async () => {
    const state = await showDeprecationNotice(makeContext(KIRO_ID));
    expect(state.deprecated).toBe(true);
  });

  it("treats the vscodium build as supported even when running inside Kiro", async () => {
    const state = await showDeprecationNotice(makeContext(VSCODIUM_ID));
    expect(state.deprecated).toBe(false);
    expect(state.recommendedReplacementId).toBeNull();
    expect(mockShowWarning).not.toHaveBeenCalled();
  });
});

describe("toast, no replacement installed", () => {
  it("offers install, remind, and dismiss", async () => {
    await showDeprecationNotice(makeContext(KIRO_ID));
    await flush();

    expect(mockShowWarning).toHaveBeenCalledTimes(1);
    const [body, ...buttons] = mockShowWarning.mock.calls[0];
    expect(body).toBe(
      `Zygos: the kiro build is disabled. Install the new ${REPLACEMENT_LABEL} to keep using Zygos.`,
    );
    expect(buttons).toEqual([
      "Install replacement",
      "Remind me later",
      "Don't show again",
    ]);
  });

  it("opens the viewlet filtered to the vscodium build on install", async () => {
    mockShowWarning.mockResolvedValue("Install replacement");
    await showDeprecationNotice(makeContext(KIRO_ID));
    await flush();

    expect(mockExecuteCommand).toHaveBeenCalledWith(
      "workbench.extensions.action.showExtensionsWithIds",
      [VSCODIUM_ID],
    );
  });

  it("snoozes for five days on remind", async () => {
    mockShowWarning.mockResolvedValue("Remind me later");
    const context = makeContext(KIRO_ID);
    const before = Date.now();
    await showDeprecationNotice(context);
    await flush();

    const update = (context.globalState.update as ReturnType<typeof vi.fn>).mock
      .calls[0];
    expect(update[0]).toBe(SNOOZE_KEY);
    expect(update[1]).toBeGreaterThanOrEqual(before + FIVE_DAYS_MS);
    expect(update[1]).toBeLessThanOrEqual(Date.now() + FIVE_DAYS_MS);
  });

  it("sets the permanent dismiss flag on don't show again", async () => {
    mockShowWarning.mockResolvedValue("Don't show again");
    const context = makeContext(KIRO_ID);
    await showDeprecationNotice(context);
    await flush();

    expect(context.globalState.update).toHaveBeenCalledWith(
      DISMISS_KEY,
      true,
    );
  });
});

describe("snooze and dismiss gate", () => {
  it("suppresses the toast while snoozed", async () => {
    const state = await showDeprecationNotice(
      makeContext(KIRO_ID, { [SNOOZE_KEY]: Date.now() + 60_000 }),
    );
    await flush();

    expect(state.snoozeUntil).toBeGreaterThan(Date.now());
    expect(mockShowWarning).not.toHaveBeenCalled();
  });

  it("shows the toast once the snooze has expired", async () => {
    await showDeprecationNotice(
      makeContext(KIRO_ID, { [SNOOZE_KEY]: Date.now() - 1 }),
    );
    await flush();

    expect(mockShowWarning).toHaveBeenCalledTimes(1);
  });

  it("suppresses the toast when dismissed, even if not snoozed", async () => {
    const state = await showDeprecationNotice(
      makeContext(KIRO_ID, { [DISMISS_KEY]: true }),
    );
    await flush();

    expect(state.dismissed).toBe(true);
    expect(mockShowWarning).not.toHaveBeenCalled();
  });

  it("still reports deprecated state while snoozed so activate() still bails", async () => {
    const state = await showDeprecationNotice(
      makeContext(KIRO_ID, { [SNOOZE_KEY]: Date.now() + 60_000 }),
    );

    expect(state.deprecated).toBe(true);
    expect(state.recommendedReplacementId).toBe(VSCODIUM_ID);
  });
});

describe("toast, replacement installed alongside", () => {
  it("offers only uninstall and reports the conflict", async () => {
    mockGetExtension.mockReturnValue({ id: VSCODIUM_ID });
    const state = await showDeprecationNotice(makeContext(KIRO_ID));
    await flush();

    expect(state.replacementInstalled).toBe(true);
    const [body, ...buttons] = mockShowWarning.mock.calls[0];
    expect(body).toBe(
      `Zygos: the kiro build is disabled. The new ${REPLACEMENT_LABEL} is already installed. Uninstall this one.`,
    );
    expect(buttons).toEqual(["Uninstall this deprecated build"]);
  });

  it("uninstalls self on request", async () => {
    mockGetExtension.mockReturnValue({ id: VSCODIUM_ID });
    mockShowWarning.mockResolvedValue("Uninstall this deprecated build");
    mockShowInfo.mockResolvedValue(undefined);
    await showDeprecationNotice(makeContext(KIRO_ID));
    await flush();

    expect(mockExecuteCommand).toHaveBeenCalledWith(
      "workbench.extensions.uninstallExtension",
      KIRO_ID,
    );
  });

  it("falls back to opening the Extensions viewlet if uninstall command throws", async () => {
    mockGetExtension.mockReturnValue({ id: VSCODIUM_ID });
    mockShowWarning.mockResolvedValue("Uninstall this deprecated build");
    mockExecuteCommand
      .mockRejectedValueOnce(new Error("command not found"))
      .mockResolvedValueOnce(undefined);
    await showDeprecationNotice(makeContext(KIRO_ID));
    await flush();

    expect(mockExecuteCommand).toHaveBeenNthCalledWith(
      1,
      "workbench.extensions.uninstallExtension",
      KIRO_ID,
    );
    expect(mockExecuteCommand).toHaveBeenNthCalledWith(
      2,
      "workbench.extensions.action.showExtensionsWithIds",
      [KIRO_ID],
    );
  });

  it("ignores snooze and dismiss: the conflict notice shows every activate", async () => {
    mockGetExtension.mockReturnValue({ id: VSCODIUM_ID });
    await showDeprecationNotice(
      makeContext(KIRO_ID, {
        [DISMISS_KEY]: true,
        [SNOOZE_KEY]: Date.now() + 60_000,
      }),
    );
    await flush();

    expect(mockShowWarning).toHaveBeenCalledTimes(1);
  });
});
