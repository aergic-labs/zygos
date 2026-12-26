# Zygos Remote SSH for Kiro

{{section:intro}}

Built for [Kiro](https://kiro.dev).

{{section:zygos-integration}}

{{section:features}}

## Requirements

- [Kiro](https://kiro.dev)
- An `ssh` binary on your PATH (OpenSSH 8.5+ recommended).

Everything else is bundled with the extension.

## Getting started

1. Install this extension in Kiro.
2. Run **Zygos Remote SSH: Connect to SSH Host...**
3. Enter `user@host` (or an `~/.ssh/config` alias).
4. A new window opens on the remote. The first connect downloads the server
   and bootstraps busybox; subsequent connects are fast.

{{section:persistent-session}}

{{section:configuration}}

{{section:custom-download}}

{{section:license}}