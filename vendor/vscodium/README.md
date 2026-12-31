# Zygos Remote SSH

{{section:intro}}

## Supported editors

- VSCodium
- IBM Bob
- Trae
- Devin
- Qoder
- Antigravity
- code-oss / VSCode-OSS
- Kiro

{{section:zygos-integration}}

{{section:features}}

## Requirements

- A supported VS Code family editor (see above)
- An `ssh` binary on your PATH (OpenSSH 8.5+ recommended).

Everything else is bundled with the extension.

## Getting started

1. Install this extension in your editor.
2. Run **Zygos Remote SSH: Connect to SSH Host...**
3. Enter `user@host` (or an `~/.ssh/config` alias).
4. A new window opens on the remote. The first connect downloads the
   server and bootstraps busybox; subsequent connects are fast.

{{section:persistent-session}}

{{section:configuration}}

{{section:custom-download}}

{{section:license}}
