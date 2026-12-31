# Changelog

## [0.12.0] - 2026-12-31

### Changed

- The kiro build (`aergic.zygos-kiro`) is now disabled. On startup it prompts to install `Zygos Remote SSH` (`aergic.zygos-vscodium`), or to uninstall itself if the replacement is already installed.
- `Zygos Remote SSH` (`aergic.zygos-vscodium`) now includes Kiro runtime and auth-file support and is renamed as the single build for all supported editors.

## [0.11.0] - 2026-12-26

### Added

- Cursor preset in the server download configuration: `cursor.blob.core.windows.net` REH tarballs, keyed on `${commit}`.

## [0.10.6] - 2026-12-26

### Changed

- `zygos.forwardAuthToken` now defaults to `"prompt"` (asks once per host and remembers the answer); legacy boolean `true`/`false` values remain accepted.
- Release workflow splits verification/build from Open VSX publishing, pins GitHub Actions by commit SHA, and runs lockfile-pinned `ovsx@1.5.0` directly instead of `npx --yes`.
- Updated bundled arm64 busybox to `1.37.0-r35` (matching x64) and added a remote version stamp so existing remotes upgrade busybox atomically.

### Fixed

- Windows askpass now runs via a Node preload (`askpass-preload.mjs`) instead of `askpass.cmd` / `cmd.exe`, and disables keyboard-interactive on Windows with OpenSSH `< 8.5`.
- Go transport now uses per-connection mutual HMAC-SHA256 authentication (with protocol versioned `tunnel-meta.json` and exit cleanup) and passes `OP.EXEC`/`OP.SPAWN` environment variables via process env instead of `sh -c` argv.
- Persistent SSH sessions now key persistence files, logs, and IPC tokens by canonical destination + port + ssh command/args so different ports on the same host never share a session.
- Server tarball downloads now fail closed on checksum fetch errors, defer cache writes until verification passes, and evict mismatched cache entries.
- Askpass now limits caching to standard password prompts (and passphrases only on OpenSSH `>= 8.5`), shows explicit confirmation dialogs for host-key prompts, and rotates the master key + unlinks `askpass.db` on clear.
- Redacted environment variable values in `execServer` spawn logs, restricted `zygos.log` dir/file modes to `0700`/`0600`, set `umask 077` before writing remote auth files, and tightened SSH host/user validation against shell metacharacters.

## [0.10.5] - 2026-12-22

### Changed

- SSH session timer now uses an 18s grace period once all windows detach, while keeping the 120s watchdog while a window is attached.

### Fixed

- Closing one window no longer kills a shared remote `zygos-tunnel` out from under other windows.
- Long tunnel ops no longer trip the idle timeout, dropped client sockets clean up their spawned process groups, and huge tunnel request args are rejected instead of eating memory.
- File transfers, SOCKS5 connects, and remote shell commands now fail promptly when the socket or proxy drops mid-flight instead of hanging.
- Re-used SOCKS5 and askpass connections no longer lose or reorder coalesced bytes or pile up duplicate prompts.
- Spawning and killing remote commands now quotes paths and validates PIDs, and failed transport setup cleans up leaked connections.

## [0.10.4] - 2026-12-21

### Changed

- Releases come from `CHANGELOG.md`: the release job bumps the version, stamps the section with the version and date, and uses it as the GitHub release notes.
- `main` blocks force-pushes and deletions. Direct pushes fail the `main-guard` check.
- GitHub Actions bumped to current majors: checkout v7, setup-node v7, setup-go v7, upload-artifact v7.
- CI runs the check matrix once per push instead of twice, packages in parallel with the checks, and no longer caches a missing `go.sum`.
- `make release-manual` / `make publish-manual` are the emergency release path.
- CI runs `npm audit --audit-level=high` and fails the run on a high or critical advisory.

### Fixed

- The ssh session no longer exits out from under live work: the idle timer was 18s, shorter than a stalled extension host, so a blocked event loop killed the session along with every in-flight exec and tunnel stream. The window is 120s now, and any authenticated request refreshes it, not just the keepalive.

## [0.10.3] - 2026-12-19

### Changed

- Dev dependency bumps: vite 8.3.5 to 8.4.4 and semver 7.8.5 to 7.8.6, clearing npm audit advisories.
- CI: feature-branch and PR checks; releases publish to Open VSX with trusted publishing.

## [0.10.2] - 2026-12-15

### Fixed

- On Linux, a bare `Host *` block in the system ssh config (stock on Ubuntu/Debian) made every name look like a configured host, so typing `user@host:port` in the connect prompt skipped literal parsing. Only a Host pattern other than `*` counts as a configured host now.
- The test suite passes on Linux: no bash-only `exec -a` in the transport test, no Windows-only state dir assumption, no writable `/ext`, and the askpass socket test binds in a real temp dir under `sh`/dash.

## [0.10.1] - 2026-12-15

### Added

- `zygos.forwardAuthToken` (default on): turn it off to stop copying the IDE sign-in token to remote hosts on connect. Kiro only for now.
- `Zygos: Clear Cached SSH Passwords and Passphrases` command.

### Changed

- `zygos.sshPath`, `configFile`, `defaultExtensions`, `httpProxy`, and `httpsProxy` are application-scoped now. Workspace values are ignored, so move them to user settings if you had them per project.
- Restrict the askpass, logging, and session-policy settings until the workspace is trusted (zygos now declares limited untrusted-workspace support).
- Host passwords are cached per destination, and a key passphrase prompt only counts when the whole prompt is one (`Enter passphrase for key '...':`). Server-sent prompt text no longer hits a cached password or gets the local-key treatment.
- SOCKS forward binds `127.0.0.1` with `ExitOnForwardFailure=yes`, and a port taken between picking it and ssh binding it is retried once on a new port.
- The session log no longer replays the previous session's lines into a new one.

### Fixed

- A host or user starting with `-` is rejected on parse, decode, and before spawn, and `--` ends option parsing before the destination. ssh was reading it as an option.
- Downloads refuse plain http everywhere except loopback, on the start URL, redirect hops, and checksum fetches. The no-checksum log line no longer claims HTTPS-only protection.
- Tar extraction goes through os.Root, so a symlink entry cannot redirect later writes outside the install dir.
- Each session server gets its own private socket dir, removed when it exits; reconnect ignores a persistence record pointing outside one.
- The transport reads the token and request header under a 10s deadline and resets the idle timer only after auth. Kill signals the process group.
- `/exec` and `/put-file` reject ids that are not `[A-Za-z0-9_-]{1,64}` and modes that are not octal digits.
- Terminal askpass runs the helper as Node (`ELECTRON_RUN_AS_NODE=1`), so password prompts work in integrated terminals; `DISPLAY` is only set when unset so X11 forwarding keeps the real display.
- The ready wait honors the handshake timeout instead of stopping at 60s while a password prompt is open.
- First-run activation no longer aborts when `vscode.env.remoteAuthority` is unavailable before the argv.json patch.
- Packaging runs the repo's vsce (npx pulled a deprecated one), busybox is pinned to 1.37.0-r32, and `npm audit` is clean.

## [0.10.0] - 2026-11-30

### Added

- Zygos falls back to a `zygos-remote` authority when another extension already owns `ssh-remote` (e.g. Trae's built-in SSH), instead of going inactive. The SSH Targets view is contributed for both authorities and recent-folder history tracks both. A hard conflict is reported only when both prefixes are taken.

### Fixed

- The Go transport's tarball extraction now counts a leading `./` as a path component, matching GNU `tar --strip-components`. VSCodium REH tarballs (rooted at `./`) no longer extract flattened, which had left the server install broken and the connection failing.
- Opening a folder over SSH before trusting it no longer toasts `No view is registered with id: zygos.hosts`, and the SSH Targets view registers when trust is granted instead of staying unbound until a reload.

## [0.9.6] - 2026-11-20

### Changed

- `appDirs` takes the app name, so artizo can share the module. No behavior change.

## [0.9.5] - 2026-11-20

### Changed

- `zygos.log` moves to `$XDG_STATE_HOME/zygos` (default `~/.local/state/zygos`) and the vscodium cache to `$XDG_CACHE_HOME/zygos` (default `~/.cache/zygos`), with the platform equivalents on Windows and macOS. `~/.zygos` is no longer created unless file logging is on.
- Session and askpass sockets use a per-process random `/tmp/zygos-*` directory instead of a uid-derived one, so another local user cannot pre-create it and block connections.
- Docs and comments: removed the remaining em-dashes.

### Removed

- The staged artizo sideload cleanup (`legacyArtizo`). Artizo retires its own sideload from the UI side now.

## [0.9.4] - 2026-11-17

### Fixed

- The Go transport failed to start after 0.9.3: the resolver still passed `--root /`, which the binary no longer defines, so it exited with status 2 before writing its meta file and every resolve timed out. The start command is now checked against the binary's own flag list in a unit test.

## [0.9.3] - 2026-11-16

### Changed

- Stages the future artizo sideload cleanup. Disabled in code, does not run.
- Go transport is no longer path-restricted: `--root /`, no write roots. Workspaces and files referenced by devcontainer.json can live anywhere, and `$HOME` was readable under any bound worth keeping.

### Fixed

- Session and askpass sockets use a short POSIX `/tmp/zygos-<hash>` directory (0700, ownership-checked) instead of `TMPDIR`, which can exceed the `sun_path` limit (#13).
- Transport read and spawn streams buffer until the first listener, so the first chunk is no longer dropped when it arrives with the response header.

### Removed

- `ExecServer.connectUnix` and transport op 13. Unused, and not part of the VS Code ExecServer API.

## [0.9.2] - 2026-11-14

### Added

- `ExecServer.connectUnix(path)` exposes the transport's unix-socket connect (op 13) to child resolvers.

## [0.9.1] - 2026-11-12

### Fixed

- The REH server no longer inherits a busybox-first PATH. Restores #5, which regressed in 0.8.0.

## [0.9.0] - 2026-11-12

### Added

- `Zygos: Reset All SSH State` command drops all refcounted sessions/transports so the next `resolve()` starts fresh. Workaround for stuck sessions (half-open TCP) that heal-on-wake can't probe for. Confirms before acting.

### Changed

- The persistent SSH session is now the only path; the legacy per-command ssh fallback is removed. One ssh session + one Go transport per authority, refcounted across `resolve()` and `resolveExecServer()` and reused on reload.

### Fixed

- The connection-token file path in resolver logs now masks the server install hash suffix.

### Removed

- The legacy non-session ssh path: `SshConnection.fromDestination` per-flow, standalone transport per-flow, the `acquireLockAndProbeZombie`/`finalizeServerStart`/`removeServerMetadata`/`releaseResolveLock` bbExec fallbacks, the `startServer` non-session branch, the control-shell ready-file poll, the `gzip -dc | tar -xC` extract fallbacks in `install.ts`, and the `forwardProcess` exit-listener dead-guard.
- `zygos.usePersistentSession` and `zygos.usePersistentConnection` are deprecated no-ops (kept in the schema so multi-version jumpers get a deprecation message instead of an unknown-setting silence).

## [0.8.1] - 2026-11-08

### Fixed

- `zygos.showServerLog` and `zygos.openTerminal` now wire `ConnectTimeout` and askpass (host-key/password/passphrase via the VS Code input box) the same way the persistent session does, instead of prompting in the terminal.
- The askpass cache's master-key migration now persists the migrated format to SecretStorage. Previously it ran in memory only and re-migrated every restart, so the key-rotation clock (`zygos.sessionKeyRotationDays`) never started for migrated users.

## [0.8.0] - 2026-11-06

### Changed

- The persistent SSH session (previously `zygos.usePersistentConnection`, experimental, default off) is now the default and renamed to `zygos.usePersistentSession` (default `true`). One ssh session + one Go transport per authority, refcounted across `resolve()` and `resolveExecServer()` and reused on reload instead of orphaned. To opt out and open a fresh ssh connection per command, uncheck `zygos.usePersistentSession`. Restart required if changed.
- OpenVSX listing descriptions shortened to a one-line summary per vendor (Kiro; VSCodium build lists VSCodium, code-oss, Trae, Devin, Antigravity, Qoder, IBM Bob).
- The `platform` block is dropped from `vendor/kiro/package.json` and `vendor/vscodium/package.json`; fork detection has lived in `src/platform/` since 0.7.0.


### Fixed

- `scripts/askpass/askpass.sh` ships with the exec bit set (git index `100755`) so unix/WSL build hosts produce an executable askpass without a post-extract step.

## [0.7.0] - 2026-11-01

### Added

- IBM Bob IDE support: `bob` in `FORK_TEMPLATES`, `applicationName` detection in `VSCodiumAdapter` (`.bobide` / `.bobide-server`, `bobide-server`).
- `getProductInfo` reads `serverDownloadUrlTemplate` from `product.json` for REH download.
- Download URL type (`custom` / `auto` / `fallback`) logged to the Output channel via shared `downloadUrlLogMessage()`.

### Fixed

- Bumped `follow-redirects`, `minimatch`, and `glob` via npm overrides to clear advisories (GHSA-mrwp-f3q8-3g9p, GHSA-g3hv-75wg-m249, GHSA-3g3m-2fjr-6pw4).

### Changed

- Keywords, README, and fork display names updated for supported IDEs; README refactored into shared sections inherited by vendor extenders.
- Go 1.26+ build requirement documented.

## [0.6.1] - 2026-10-30

### Fixed

- Bumped `qs` to 6.17.1 (transitive via `@vscode/vsce`, build-only) to clear a moderate DoS advisory.

## [0.6.0] - 2026-10-26

### Fixed

- `apex → remote-ssh` heals after laptop sleep without a reload dialog. Both fast-paths probe the shared ssh session before reuse, mark it dead on failure, fall through to a fresh transport, and throw an `ECONNREFUSED`-shaped dead-guard error so vscode re-resolves.
- `apex → remote-ssh → devcontainer` heals the same way; the session fast-path probe above closes the `resolve()` gap the 0.5.1 `acquireTransport` probe left.
- SOCKS5 connect errors propagate their native `code`/`syscall` (`ECONNREFUSED` + `connect`) so vscode classifies them as retryable.
- `npm audit` advisories cleared.
- `"No view is registered with id: zygos.hosts"` toast in `apex → ssh → devcontainer` windows; `createTreeView("zygos.hosts")` is now gated on `remoteName` (the view is contributed `ssh-remote`-only).

### Changed

- Experimental persistent SSH connection (`zygos.usePersistentConnection`) uses a Go transport instead of Node.js. One ssh connection, one SOCKS5 forward, one Go transport per authority, refcounted across `resolve()` and `resolveExecServer()`; reload reuses a running transport instead of orphaning it.
- Session-path remote execs ride the Go transport (`transport.exec`) instead of the ssh-session control shell, skipping it for bookkeeping round-trips (resolve lock, PID/port metadata, conn-token, nohup wrapper, ready-file poll, error-log tail). The health-monitor ssh-alive ping keeps the control shell.
- Server tarball upload progress (`[install] upload N%`) reports every 5% instead of 1%, matching download.
- Go transport writes one atomic `tunnel-meta.json` (port/pid/token) instead of three files; the reuse probe and dead-pid reap read it in one `cat` round-trip.
- REH ready-file wait uses a `waitForFile` transport op (one blocking call) instead of the 1s `cat` poll loop. Default path keeps the poll.
- Session-path `startTransport` drops the separate `~/.ssh-remote` `mkdir -p`; the first `putFile` creates the parent inside the Go `doPut` op.
- Go transport self-generates its bearer token from `crypto/rand` instead of a `--token-file`; the token ships in `tunnel-meta.json`, dropping one `putFile` round-trip and the pre-listener window.
- `killSharedTransport` reaps the pid from `tunnel-meta.json` and removes `tunnel-meta.json` + `tunnel.log` (the old `tunnel-pid`/`token`/`port` files the Go binary no longer writes); the stale-pid kill was a no-op since the meta-file consolidation.

## [0.5.1] - 2026-10-14

### Fixed

- SSH Targets tree view registered unconditionally on activation, fixing "No view is registered with id: zygos.hosts" on reload in an ssh-remote window. The view's `remoteName` already gates visibility; the provider registration is always safe.

## [0.5.0] - 2026-10-12

### Added

- Experimental persistent SSH connection (`zygos.usePersistentConnection`): reuse one long-lived ssh process per window instead of spawning one per command. Faster, with fewer repeated auth prompts. Requires a full restart.
- `zygos.sessionKeyRotationDays` setting for the persistent connection master key.

### Fixed

- Remote server PID discovery now matches `out/server-main.js` instead of the install path, so the recorded PID is the server, not the `sh` wrapper or the ssh tunnel.
- SOCKS forward exit logs now include the ssh stderr tail, so a forward dying before remote setup shows why instead of just `code=255`. (#11)
- Dev-dep advisories cleared via a `@vscode/vsce` 4.0.0 override and `npm audit fix`.

## [0.4.10] - 2026-10-01

### Added

- New `zygos.handshakeTimeout` setting (default 30s, was hardcoded 15s) for the full SSH handshake including 2FA. When askpass is active, the floor is 2min so password entry isn't rushed.
- New `zygos.tcpTimeout` setting (default 15s, 0 = system default) for the TCP-only connection phase, passed as `-o ConnectTimeout=N`.

## [0.4.9] - 2026-09-28

### Fixed

- Forwarded ssh agent (`ForwardAgent yes`) keeps working after reconnects: each window's terminals use a stable `SSH_AUTH_SOCK` symlink, repointed on every connection.

## [0.4.8] - 2026-09-22

### Fixed

- Tree view now passes the ssh config alias (not the resolved host) to ssh, so `Host` block directives (`ProxyJump`, `User`, `IdentityFile`, `ControlMaster`) are honored. (#7)
- `zygos.configFile` and `zygos.sshPath` are now honored by the resolver and the open-terminal / server-log commands; `~` is expanded in both.

## [0.4.7] - 2026-09-19

### Fixed

- All SSH exec commands now run under `sh -c` (or are simple single-binary commands), so non-POSIX shells like fish don't break the install flow or the exec server. (#7)

## [0.4.6] - 2026-09-18

### Fixed

- Probe output now anchors on a per-invocation nonce marker, so shell-init output can't corrupt the parsed fields and break busybox bootstrap. (#6)

## [0.4.5] - 2026-09-17

### Fixed

- Save/restore busybox PATH so it does not leak busybox coreutils into the vscodium server. (#5)
- Dev-dep advisories: `vitest`/`@vitest/mocker` (GHSA-82fw-gwwq-j7x9) and `js-yaml` (GHSA-2883-xcg3-v3hh) via vitest 4→5 bump and transitive update.
- Fixes for various lint warnings from the dep updates.

## [0.4.4] - 2026-09-04

### Fixed

- High- and moderate-severity advisories in transitive dev deps (`fast-uri`, `qs`) via `npm audit fix`.

## [0.4.3] - 2026-08-22

### Fixed

- Auth token forwarding now includes the `<clientIdHash>.json` registration sibling so the remote can refresh its own tokens. Previously only `kiro-auth-token.json` was forwarded; the remote would sign out ~1 hour into every session. (#4)
- Auth file writes are now atomic (temp + mv) and non-fatal on read-only mounts.
- Busybox bootstrap now runs before the `installPresent` early return. A host provisioned by another extension can have the server installed but no busybox, breaking downstream `bbExec` calls. (#3)

## [0.4.2] - 2026-08-21

### Added

- Recent folders in the Remote Explorer tree, with Forget context menu.
- Host items show `user@host` when the ssh config has a `User` directive.
- Auto-refresh the tree when folder history changes (connect, forget).

### Fixed

- High-severity advisory in `nanoid` (transitive dep) via `npm audit fix`.

## [0.4.1] - 2026-08-07

- Fixed high-severity advisories in transitive dev deps (brace-expansion, fast-uri, js-yaml).

## [0.4.0] - 2026-07-29

### Added

- On-disk REH download cache (cacache) keyed on the original URL. Cache hits skip the network. 2GB cap with async prune.
- Retry with exponential backoff for transient HTTP and network errors.

### Changed

- Improved resolve time with consolidated lifecycle SSH probes.
- ESLint vendor override block replaces blanket ignore.

## [0.3.0] - 2026-07-26

### Added

- `${PRODUCT_NAME}` token in the config webview HTML.
- Vitest lcov + html coverage reporters.
- Tests for `forkTemplates`, `mergeConfig`, `secureTempDir` EEXIST retry, askpass cache sweep, `AskpassServer.generateSocketPath`.

### Changed

- Askpass env vars renamed to `AERGIC_SSH_ASKPASS_*` and `aergic-askpass-` socket prefix, shared with artizo.
- Server install probes HOME, arch, busybox, and existing install in a single SSH call.
- `resources/webview/` renamed to `resources/serverDownload/`.
- `src/server/` moved to `src/remote/`.
- ESLint upgraded to 10.8.0.

### Fixed

- Batched remote probe had an unclosed `$(`; parse by `:::` markers. Throws on empty HOME.
- `ssh host:port` destination; pass `[-p, port, user@host]` as separate args.
- Leaked ssh processes when resolve fails after server start.
- Unhandled `'error'` on the dirty askpass db.
- Stale-lock reclaim race in `lifecycle.ts`.
- Global connection-token file shared across installs; filename now per install path.
- Probe timer rescheduled after `stop()`.
- Label formatter re-registered per resolve, never disposed.
- Webview message listener outlived the panel.
- Unhandled rejection in the webview `getState` handler.
- Stdin writer hung/leaked when the remote exited early.
- `dispose()` racing `init()`'s key rotation.
- Unvalidated PID interpolated into `kill` commands.
- `fs.stat` misclassifying empty regular files.
- Conflict popup re-shown on every extension change.
- `OutputChannel` never disposed.
- `resolveExecServer` leak for the same authority.
- `askpassServer.stop()` could hang forever.
- Passphrase validated twice per prompt.
- Commit interpolated into sed without validation.
- Env var names unquoted in `buildCommand`.
- Unresolved URL placeholders silently returned.
- `ls -F` indicator chars `=`, `|` leaking into names.
- Empty error dialog on wrong runtime.
- SSRF guard bypassable via non-dotted IP forms.
- `zygos.hosts` tree view registered too late; VS Code showed "No view is registered" toast when restoring view state in a new ssh-remote window before activation finished.
- `CHANGELOG.md` excluded from VSIX; Open VSX surfaces it on the extension page.

## [0.2.0] - 2026-07-22

### Added

- VSCode-OSS support: maps the local version to the highest
  VSCodium reh release `<=` local via a bundled version list plus
  an append-only runtime cache. New `${nearestVsCodiumVersion}`
  template variable for custom mode.
- Commit patching after server tarball extraction (sed-based) so
  cross-fork downloads pass VS Code's client/Server commit check.
- `make vscodium-versions` target to refresh the bundled version
  list (manual, not part of `make build`).
- Apply buttons in the config webview now show in-flight and
  success/failure status.

### Changed

- Fork template picker in the config webview now uses an explicit
  Load button instead of applying on selection.
- Config webview: status widgets renamed from `test-result` to
  `status`, placed consistently above their button row.
- Static `node:fs/promises` import in sshConfig (was lazy).

### Removed

- Brand-string guard script (`scripts/guard-bundle.mjs`) and its
  build/lint integrations.

## [0.1.0] - 2026-07-12

### Added

- Checksum integrity checks for vendor reh downloads (sidecar or
  manifest, sha256/md5). Per-fork defaults with user override.
- Busybox binaries from Alpine 3.24, downloaded at build
  time with pinned SHA256 verification and provenance manifest.
- CSP nonce on config webview.
- `checksumMethod` selector in the download config webview.
- Build instructions in README.
- Key rotation for askpass cache master key
  (`zygos.askpassKeyRotationDays`).

### Changed

- Askpass cache writes are now awaited before dispose to prevent
  data loss.
- `make package` always re-downloads and verifies busybox.

### Fixed

- Various fixes for config, activation, build.
- chmod askpass.sh on activation (Unix) to fix missing
  executable bit from Windows-packed VSIX.

## [0.0.1] - 2026-07-11

### Added

- SSH resolver using `ManagedResolvedAuthority` with a `ssh -D` SOCKS5
  transport and `ManagedMessagePassing`.
- `resolveExecServer` implementation for devcontainer chaining (artizo).
- Auto-detected server download URL from `product.json`, with a
  configuration wizard for custom templates (VSCodium build only).
  Supports VSCodium, code-oss, Trae, Devin, Antigravity, and
  Qoder.
- Vendored busybox bootstrap on the remote for a known POSIX environment.
- Client-side server tarball download, streamed over SSH stdin.
- Server reuse across windows - detects existing running server instead
  of killing and restarting.
- Sleep/wake resilience via timer-skew detection that repairs the SSH
  tunnel after OS sleep/hibernate.
- Askpass: password and passphrase prompts surface as VS Code input
  boxes, with retry for wrong passphrases.
- Persistent encrypted askpass cache (SecretStorage + AES-256-GCM)
  with configurable TTL (`zygos.askpassCacheTtl`), shared across windows.
  Wrong host passwords are detected and evicted on resolve failure.
- Conflict detection for built-in or installed SSH extensions that
  own the `ssh-remote` authority, with guided disable instructions.
- argv.json patcher to enable proposed APIs (`resolvers`,
  `contribViewsRemote`) on VS Code forks.
- Per-vendor builds for Kiro and VSCodium.
- Host tree view with SSH targets, open terminal, server log, and open
  folder in new window actions.
- Configuration settings: `zygos.sshPath`, `zygos.configFile`,
  `zygos.logLevel`, `zygos.askpass`, `zygos.askpassCacheTtl`,
  `zygos.defaultExtensions`, `zygos.httpProxy`, `zygos.httpsProxy`,
  `zygos.serverDownload`.

[Unreleased]: https://github.com/aergic-labs/zygos/compare/v0.12.0...HEAD
[0.12.0]: https://github.com/aergic-labs/zygos/compare/v0.11.0...v0.12.0
[0.11.0]: https://github.com/aergic-labs/zygos/compare/v0.10.6...v0.11.0
[0.10.6]: https://github.com/aergic-labs/zygos/compare/v0.10.5...v0.10.6
[0.10.5]: https://github.com/aergic-labs/zygos/compare/v0.10.4...v0.10.5
[0.10.4]: https://github.com/aergic-labs/zygos/compare/v0.10.3...v0.10.4
[0.10.3]: https://github.com/aergic-labs/zygos/compare/v0.10.2...v0.10.3
[0.10.2]: https://github.com/aergic-labs/zygos/compare/v0.10.1...v0.10.2
[0.10.1]: https://github.com/aergic-labs/zygos/compare/v0.10.0...v0.10.1
[0.10.0]: https://github.com/aergic-labs/zygos/compare/v0.9.6...v0.10.0
[0.9.6]: https://github.com/aergic-labs/zygos/compare/v0.9.5...v0.9.6
[0.9.5]: https://github.com/aergic-labs/zygos/compare/v0.9.4...v0.9.5
[0.9.4]: https://github.com/aergic-labs/zygos/compare/v0.9.3...v0.9.4
[0.9.3]: https://github.com/aergic-labs/zygos/compare/v0.9.2...v0.9.3
[0.9.2]: https://github.com/aergic-labs/zygos/compare/v0.9.1...v0.9.2
[0.9.1]: https://github.com/aergic-labs/zygos/compare/v0.9.0...v0.9.1
[0.9.0]: https://github.com/aergic-labs/zygos/compare/v0.8.1...v0.9.0
[0.8.1]: https://github.com/aergic-labs/zygos/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/aergic-labs/zygos/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/aergic-labs/zygos/compare/v0.6.1...v0.7.0
[0.6.1]: https://github.com/aergic-labs/zygos/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/aergic-labs/zygos/compare/v0.5.1...v0.6.0
[0.5.1]: https://github.com/aergic-labs/zygos/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/aergic-labs/zygos/compare/v0.4.10...v0.5.0
[0.4.10]: https://github.com/aergic-labs/zygos/compare/v0.4.9...v0.4.10
[0.4.9]: https://github.com/aergic-labs/zygos/compare/v0.4.8...v0.4.9
[0.4.8]: https://github.com/aergic-labs/zygos/compare/v0.4.7...v0.4.8
[0.4.7]: https://github.com/aergic-labs/zygos/compare/v0.4.6...v0.4.7
[0.4.6]: https://github.com/aergic-labs/zygos/compare/v0.4.5...v0.4.6
[0.4.5]: https://github.com/aergic-labs/zygos/compare/v0.4.4...v0.4.5
[0.4.4]: https://github.com/aergic-labs/zygos/compare/v0.4.3...v0.4.4
[0.4.3]: https://github.com/aergic-labs/zygos/compare/v0.4.2...v0.4.3
[0.4.2]: https://github.com/aergic-labs/zygos/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/aergic-labs/zygos/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/aergic-labs/zygos/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/aergic-labs/zygos/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/aergic-labs/zygos/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/aergic-labs/zygos/compare/v0.0.1...v0.1.0
[0.0.1]: https://github.com/aergic-labs/zygos/releases/tag/v0.0.1
