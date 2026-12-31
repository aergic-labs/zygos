/*
 * Copyright (c) 2026 Aergic Labs, LLC
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as path from "node:path";
import * as fs from "node:fs";

import * as vscode from "vscode";
import { detectPlatform, getProductInfo, readProductJson } from "./platform";
import { showDeprecationNotice } from "./lifecycle/deprecation";
import { Logger } from "./common/logger";
import { disposeSocketDir } from "./common/temp";
import { cacheDir } from "./common/appDirs";
import {
  chooseAuthorityPrefix,
  clearConflict,
  findConflictingExtensions,
  reportConflict,
  showConflictInfo,
  type AuthorityChoice,
} from "./builtin-disable";
import { checkArgvAndPromptRestart } from "./platform/argv";
import { registerHostCommands } from "./host";
import { registerResolver } from "./resolver";
import {
  FolderHistoryManager,
  captureCurrentWorkspace,
} from "./remote/folderHistory";
import { registerServerDownloadPanel } from "./webviews/serverDownloadPanel";
import { FORK_TEMPLATES } from "./platform/forkTemplates";
import { initCache, disposeCache, clearAllCached } from "./ssh/askpassCache";
import { safeRemoteAuthority } from "./common/env";
import { initSshSessionSecret, disposeSshSessionSecret, sshSessionSecretReady } from "./ssh/sshSessionSecret";
import { initVscodiumFeed } from "./remote/vscodiumFeed";
import { configureDownloadCache, maybePruneCache } from "./remote/download";
import {
  currentResolverScheme,
  isZygosScheme,
  setAuthorityPrefix,
  SSH_REMOTE,
  ZYGOS_PREFIXES,
  ZYGOS_REMOTE,
} from "./ssh/authority";

// Build-time flag determines the published extension name.
declare const HAS_KIRO_ADAPTER: boolean;
declare const HAS_VSCODIUM_ADAPTER: boolean;
declare const __BUILD_ID__: string;

export async function activate(
  context: vscode.ExtensionContext,
): Promise<void> {
  const logger = new Logger("Zygos");
  context.subscriptions.push(logger);

  // Disabled builds (kiro) show the notice and register nothing else.
  // Run before detectPlatform/isValidRuntime so a kiro VSIX in VSCodium
  // gets the notice instead of a runtime-mismatch error.
  const deprecation = await showDeprecationNotice(context);
  if (deprecation.deprecated) {
    logger.info(
      `[activate] ${deprecation.selfId} is disabled (replacementInstalled=${deprecation.replacementInstalled}); skipping activation`,
    );
    return;
  }

  const platform = detectPlatform();

  // Bail if this extension was loaded into the wrong editor.
  // Only the kiro build restricts its runtime; vscodium allows any.
  if (!platform.isValidRuntime()) {
    const message = HAS_KIRO_ADAPTER
      ? "Zygos: this build runs in Kiro only. Install the zygos build matching your editor."
      : "Zygos: this extension is not compatible with your editor. Install the build matching your editor.";
    logger.error(message);
    void vscode.window.showErrorMessage(message);
    return;
  }

  // Pick the authority prefix before the tree view registers, so it
  // builds authorities with the right scheme from its first render.
  // `ssh-remote` is preferred; `zygos-remote` is the fallback when
  // another extension owns `ssh-remote`. Only when both are taken is
  // there a hard conflict. Conflict detection is apex-only; remote
  // contexts have no resolver conflict, and Kiro has no conflicting
  // extensions.
  const checkConflicts = HAS_VSCODIUM_ADAPTER && !vscode.env.remoteName;
  let authorityChoice: AuthorityChoice;
  if (checkConflicts) {
    authorityChoice = chooseAuthorityPrefix(platform, logger);
  } else {
    // Not the apex local window: register only the scheme this window
    // needs. A plain SSH window uses its own scheme; a devcontainer
    // window uses the chained parent's scheme.
    const scheme = currentResolverScheme(
      vscode.env.remoteName,
      safeRemoteAuthority(),
    );
    authorityChoice = {
      prefix: scheme,
      conflictIds: [],
      registerPrefixes: [scheme],
    };
  }
  setAuthorityPrefix(authorityChoice.prefix);

  // Register the host tree view synchronously before any async work.
  // VS Code restores view state early in window init; if createTreeView
  // hasn't run yet when it tries, it shows "No view is registered with
  // id: zygos.hosts". The view is declared with remoteName
  // ["ssh-remote", "zygos-remote"] so VS Code only shows it on the apex
  // or in one of those remote windows; we register unconditionally so the
  // early probe always finds the provider.
  //
  // Recent-folder history for the SSH Targets tree. Namespaced per
  // extension so it never collides with artizo's container history when
  // both are installed in the same IDE. zygos is extensionKind ["ui"], so
  // it only runs on the apex, even inside an SSH remote window. There,
  // workspaceFolders are `vscode-remote://<prefix>+<hex>/path` URIs,
  // exactly what the shared `captureCurrentWorkspace` helper filters for.
  // It writes to the APEX globalState, the same store the tree reads, so
  // recent folders appear on the client where the SSH Targets tree lives,
  // not stranded on the remote host.
  const folderHistory = new FolderHistoryManager({
    state: context.globalState,
    keyPrefix: "zygos",
  });
  registerHostCommands(context, logger, folderHistory);

  logger.info(`Activating on ${platform.name} (build ${__BUILD_ID__})`);

  // Capture on activation when connected to an SSH remote (a folder is
  // already open), and whenever the workspace folders change. Fire-and-
  // forget: never fail activation.
  const capture = (): void => {
    if (!isZygosScheme(vscode.env.remoteName)) return;
    void captureCurrentWorkspace(folderHistory, ZYGOS_PREFIXES).catch((err) =>
      logger.info(
        `[history] capture failed: ${err instanceof Error ? err.message : String(err)}`,
      ),
    );
  };
  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(capture),
  );

  // On activation inside an SSH remote window, capture the open folder(s).
  capture();

  // Config webview - available in all builds.
  registerServerDownloadPanel(context, {
    configNamespace: "zygos",
    commandId: "zygos.configureServerDownload",
    panelTitle: "Zygos Server Download",
    productName: "Zygos",
    webviewSubdir: "resources/serverDownload",
    logger,
    getDownloadInfo: () => {
      const adapter = detectPlatform();
      return { adapter, info: getProductInfo(adapter) };
    },
    readProductJson,
    forkTemplates: FORK_TEMPLATES,
  });

  // Report a hard conflict (both prefixes taken). Only on apex;
  // remote/ssh/devcontainer contexts have no resolver conflict. Kiro
  // does not have conflicting extensions.
  if (checkConflicts) {
    if (authorityChoice.conflictIds.length > 0) {
      const conflictIds = authorityChoice.conflictIds;
      await reportConflict(conflictIds, logger);
      // Register the conflict info command so the user has one
      // visible command explaining why zygos is inactive.
      context.subscriptions.push(
        vscode.commands.registerCommand(
          "zygos.showConflictInfo",
          () => showConflictInfo(conflictIds, logger),
        ),
      );
      // Watch for extension changes - conflict may resolve if user
      // disables the conflicting extension.
      context.subscriptions.push(
        vscode.extensions.onDidChange(async () => {
          const ssh = findConflictingExtensions(platform, logger, SSH_REMOTE);
          const zygos = findConflictingExtensions(platform, logger, ZYGOS_REMOTE);
          if (ssh.length === 0 || zygos.length === 0) {
            logger.info("[conflict] resolved, reloading...");
            void vscode.commands.executeCommand(
              "workbench.action.reloadWindow",
            );
          }
        }),
      );
      logger.info("[activate] resolver not registered due to conflict");
      return;
    }
    await clearConflict();
  }

  // Patch argv.json to enable proposed APIs (resolvers, contribViewsRemote).
  const needsRestart = await checkArgvAndPromptRestart(platform, logger);
  if (needsRestart) {
    logger.info("[activate] awaiting restart after argv.json patch");
    return;
  }

  // Ensure askpass.sh is executable on Unix. VSIX packed on
  // Windows does not preserve permission bits.
  if (process.platform !== "win32") {
    const askpassSh = path.join(context.extensionPath, "scripts", "askpass", "askpass.sh");
    try {
      fs.chmodSync(askpassSh, 0o755);
    } catch {
      // best-effort; file may not exist in some builds
    }
  }

  // Initialize the persistent askpass cache before any resolve attempt.
  const storageDir = context.globalStorageUri.fsPath;
  fs.mkdirSync(storageDir, { recursive: true });
  const ttlHours = vscode.workspace
    .getConfiguration("zygos")
    .get<number>("askpassCacheTtl", 8);
  const rotationDays = vscode.workspace
    .getConfiguration("zygos")
    .get<number>("askpassKeyRotationDays", 7);
  logger.info(`[activate] askpass cache TTL: ${ttlHours}h, key rotation: ${rotationDays}d`);
  await initCache(
    context.secrets,
    path.join(storageDir, "askpass.db"),
    logger,
    "zygos.askpass.masterkey",
    ttlHours,
    rotationDays,
  );

  // Initialize the ssh session secret. The persistent session is the only
  // path now; without the secret, resolve()/resolveExecServer() cannot build
  // an SshSession and will surface a hard failure.
  const sessionKeyRotationDays = vscode.workspace
    .getConfiguration("zygos")
    .get<number>("sessionKeyRotationDays", 7);
  await initSshSessionSecret(
    context.secrets,
    logger,
    "zygos.sshSession.masterkey",
    sessionKeyRotationDays,
  );
  logger.info("[activate] persistent session enabled");

  // Initialize the VSCodium release feed used by the vscode-oss fork.
  // Bundled list ships in the VSIX; per-user cache is append-only.
  initVscodiumFeed({
    bundledPath: path.join(context.extensionPath, "tools", "vscodium", "versions.json"),
    cachePath: path.join(cacheDir("zygos"), "vscodium-versions.json"),
  });

  // On-disk cache for REH tarball downloads. Keyed on the original
  // (pre-redirect) URL, which encodes commit+arch+binaryName. Permanent
  // until the 2GB cap prunes oldest entries or the user clears it.
  const rehCacheDir = path.join(storageDir, "reh-cache");
  fs.mkdirSync(rehCacheDir, { recursive: true });
  configureDownloadCache(rehCacheDir, {
    onCacheStatus: (status, u) =>
      logger.info(`[download] cache=${status} url=${u}`),
    onRetry: (cause, u) =>
      logger.info(`[download] retrying ${u}: ${cause instanceof Error ? cause.message : String(cause)}`),
  });
  void maybePruneCache();

  // Register the authority resolver.
  let resolver: ReturnType<typeof registerResolver> | undefined;
  try {
    resolver = registerResolver(
      context,
      logger,
      authorityChoice.registerPrefixes,
    );
    logger.info(
      `[activate] resolver registered for ${authorityChoice.registerPrefixes.join(", ") || "none"}`,
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error(`[activate] failed to register resolver: ${msg}`);
    return;
  }

  // Manual escape hatch for stuck sessions: drop all refcounted
  // sessions/transports so the next resolve() starts fresh. With the
  // legacy fallback removed in 0.9.0, this is the workaround for
  // half-open TCP cases heal-on-wake can't probe for.
  // Cached passwords and passphrases survive a reset of the in-memory
  // state; this is the way to drop them on demand.
  context.subscriptions.push(
    vscode.commands.registerCommand("zygos.clearAskpassCache", async () => {
      await clearAllCached();
      void vscode.window.showInformationMessage(
        "Zygos: cached SSH passwords and passphrases cleared.",
      );
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand(
      "zygos.resetAllSshState",
      async () => {
        const confirm = await vscode.window.showWarningMessage(
          "Reset all Zygos SSH state? Active transfers and exec sessions will be interrupted.",
          { modal: true },
          "Reset",
        );
        if (confirm !== "Reset") return;
        resolver?.resetAllState();
      },
    ),
  );

  logger.info(`Activated on ${platform.name}`);
}

export async function deactivate(): Promise<void> {
  await disposeCache();
  if (sshSessionSecretReady()) disposeSshSessionSecret();
  disposeSocketDir();
}
