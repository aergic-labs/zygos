# Zygos Agent Instructions

## Critical: Stop means stop

When the user says "stop", "STOP", "wait", "hold on", or any similar
interruption; stop immediately. Do not finish your thought. Do not run one
more tool. Do not add a closing sentence. End your turn right then.

## Critical: Answer first; edit only on explicit go

Treat questions, commentary, observations, and mixed question-plus-statement
turns as read-only: answer the question, state your proposal if any, and end
your turn. Wait for an explicit go ("fix it", "implement", "do that", "both",
"all", "ship it") in a later turn before editing files, installing, or
committing.

## Critical: Never revert or discard working-tree changes

Never run `git checkout`, `git reset`, `git restore`, `git clean`, or any
other command (rm, etc) that reverts, discards, or overwrites working-tree
changes without explicit permission. This includes `git checkout -- <file>`
and `git checkout HEAD -- <file>`. If a file is broken, explain the situation
and ask before reverting.

## Critical: NO EMDASHES ANYWHERE

Do not use emdashes or endashes anywhere in code, comments, changelog
entries, commit messages, docs, or any other text you write in this repo. Use
a colon, semicolon, comma, parenthetical, or plain rewording instead. This is
a hard rule; do not insert them for emphasis or rhythm.

## Critical: Comments and docs are ultra-terse, not LLM-like

Code comments, changelog entries, commit messages, and docs must be ultra-terse
while keeping all information present. No filler ("it is worth noting that",
"please note", "as a matter of fact"). No hedging ("this might", "could
potentially"). No narration of obvious steps. No restating the code in English.
Say what the reader needs to know that the code does not say. State the
constraint or the why. Then stop. One line if possible, multiple lines only
when the why genuinely needs more. Write like a senior engineer's PR comments,
not like a chatbot explaining its work.

## Plan Execution

When executing a plan documented in a Markdown file, read the plan
first and obey its `Guardrails` section. Those
constraints are mandatory. If one conflicts with another requirement
or makes the plan infeasible, stop and explain before proceeding. Do
not silently waive, reinterpret, or work around a constraint.

## Shell: detect before assuming

The shell environment is **configurable** and may not be what you expect.
On this machine it is git-bash, but don't hardcode that assumption in
general. Before running shell commands, probe with `echo $SHELL` or
`echo $0` if unsure. Never assume PowerShell on Windows or bash on macOS,
verify first.

## Command quick reference

| Task | Command | Notes |
|------|---------|-------|
| Type-check | `make typecheck` | `tsc --noEmit`, ~3s |
| Lint | `make lint` | tsc + eslint + knip |
| Unit tests | `make test` | `vitest run` |
| Full quality gate | `make check` | lint + test |
| Build bundle + tunnel | `make build` | typecheck + busybox + Go tunnel + esbuild |
| Build single VSIX | `make package-kiro` | Full build + package for kiro |
| Build both VSIXs | `make package` | kiro + vscodium |
| Manual release | `make release-manual` | emergency only; CI cuts releases normally |

## Pipeline (what to run, and when)

```
After any code change:
  1. make typecheck     - TypeScript errors
  2. make test          - vitest (fast)

Before considering work done:
  3. make lint          - tsc + eslint + knip
  4. make test          - One more time, clean exit

Before committing (or when asked to validate fully):
  5. make check         - lint + all tests
```

## CI and releases

Trunk-based, PRs required. Branch from `main` for anything behavior-affecting.

- Push a feature branch: `ci` runs check + build on Ubuntu, Node 22.20 and 24.
- Open a PR to `main`: `pr` adds VSIX packaging (kiro + vscodium). Squash-merge titles
  must be conventional commits.
- Changelog is hand-written. Start a `## [Unreleased]` section at the top of
  `CHANGELOG.md` and add your lines (`### Added` / `### Changed` / `### Fixed`).
  One section only — it accumulates between releases; the release job stamps it
  with the version and date and removes it.
- Merge to `main`: `release` bumps from conventional commits since the last `v*`
  tag (`feat` minor, `fix`/`perf` patch, `BREAKING` major, pre-1.0 minor). No bump
  (`ci:`, `chore:`, `docs:`, `test:`) → nothing publishes, Unreleased just grows.
  With a bump it stamps `## [X.Y.Z] - date`, adds a fresh `## [Unreleased]`, pushes
  `chore(release): vX.Y.Z [skip ci]`, builds both VSIXs, publishes to Open VSX via
  trusted publishing (OIDC), and uses the stamped section as the GitHub Release notes.
  A `feat`/`fix` with no Unreleased entry fails the job.
- Never hand-edit the version in `package.json`/`package-lock.json`, or add a version
  heading — the release job owns both.
- `main` blocks force-pushes and deletions. Direct pushes aren't blocked — the
  `main-guard` check fails them, so land changes via PR.
- A local GitHub admin token env var is available for API reads; never use in CI.

## Rules

### Go transport lives in `go/tunnel/`

The Go transport server source is in `go/tunnel/`; cross-compiled binaries
land in `tools/tunnel/` (gitignored, shipped in the VSIX). `make build` and
`make package` rebuild the Go binary. Don't edit compiled output in
`tools/tunnel/`; edit the Go source and rebuild.

### Shared-from-zygos files

Some files in the sibling `../artizo` tree are synced 1:1 from this repo via
`make sync-shared` (run from artizo). The list of synced files lives in
artizo's Makefile `SHARED_FROM_ZYGOS` variable. When editing a file that
appears in that list, edit it here in zygos, then run `make sync-shared` from
artizo to propagate.
