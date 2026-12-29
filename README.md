<p align="right"><a href="./README.zh-CN.md">简体中文</a></p>

![Instance Hub](./assets/cover.jpg)

# Instance Hub

**Multi-instance orchestrator plugin for [Orca](https://www.onorca.dev/).** Run multiple soft-isolated headless Orca sub-instances (`orca serve`) with scannable mobile pairing QR codes, browser access, one-way main Orca linking, shared workspaces, and lifecycle tied to the main Orca app.

- **Plugin Directory**: https://www.onorca.dev/plugins/yongnianliu/orca-instance-hub
- **Repository**: https://github.com/yongnianliu/orca-instance-hub
- **Install**: `orca plugin install yongnianliu/orca-instance-hub`

---

## Why Instance Hub?

When working with Orca Mobile, separate project environments, or experimental workflows, you often want dedicated Orca runtime servers without juggling terminal tabs, manual environment variables, or orphaned background processes.

**Instance Hub** turns your main Orca desktop app into a single control plane for headless sub-instances:

- **Follow-Main Lifecycle**: Automatically starts configured `autoStart` sub-instances when Orca launches, cleans up stale PIDs on startup, alerts you via desktop notifications if an instance crashes, and gracefully shuts down (`SIGTERM` with `SIGKILL` fallback) every managed sub-instance when Orca exits or the plugin deactivates.
- **Soft-Isolated Headless Profiles**: Each sub-instance gets its own UUID (`ORCA_INSTANCE_ID`), isolated data directory (`ORCA_USER_DATA_PATH`, default `~/.orca/instances/<slug>`), dedicated port (auto-allocated from `6801`, skipping main Orca's `6768`), and runs on `ORCA_SERVE_RUNTIME=orcad` (no extra Electron window or macOS Dock icon).
- **Scannable Mobile Pairing QR Code**: Automatically fetches pairing credentials on startup and renders a crisp, pixel-perfect black-on-white QR code (with a 4-module white quiet zone for reliable scanning in dark mode). Supports **Save QR PNG**, **Copy Link**, **Refresh / Rotate**, and optional **Orca Relay (`--relay`)** for pairing outside your LAN/Tailnet.
- **Browser & Desktop Access**: Displays the live Browser Web Client URL (`Open` directly in your browser) and Desktop Pairing Code.
- **One-Way Link & Unlink to Main Orca**: Register or remove a running sub-instance in your main Orca app with one click (`orca environment add` / `orca environment rm`), keeping your main Orca cleanly in control.
- **On-Demand Shared Projects**: Pick local projects from main Orca (`workspace:read`) or add custom absolute paths, then sync them idempotently to each sub-instance (`orca repo add`, auto-detecting `git` vs `folder`) with live sync status.
- **Full Management UX & Bilingual UI**: Create and edit instances with port-collision validation, restart-required indicators, bulk actions (`Start Auto`, `Restart All`, `Stop All`), status bar indicator (`Instances X/Y`), command palette commands, and automatic English / Chinese (`zh-*`) UI based on `orca.locale`.

---

## Screenshots

### Dark Theme

![Instance Hub Dark Theme](./assets/screenshot-dark.png)

### Light Theme

![Instance Hub Light Theme](./assets/screenshot-light.png)

---

## Installation & Approval

Because `instance-hub` spawns and supervises local `orca serve` processes, it uses the `trusted-worker` execution profile and requests three minimal capabilities (`storage:own`, `notifications:show`, `workspace:read`). Orca requires your explicit approval before enabling it.

### Install from GitHub (Recommended)

```sh
# 1. Inspect grants and get the approval fingerprint
orca plugin install yongnianliu/orca-instance-hub

# 2. Review the printed capabilities & approve with the exact fingerprint shown
orca plugin install yongnianliu/orca-instance-hub --approve <fingerprint>

# 3. Open the Instance Hub sidebar panel
orca plugin open yongnianliu.instance-hub --panel instance-hub
```

You can also browse and install it from the Orca Plugin Directory:
https://www.onorca.dev/plugins/yongnianliu/orca-instance-hub

### Install from a Local Folder

```sh
git clone https://github.com/yongnianliu/orca-instance-hub.git
cd orca-instance-hub
orca plugin install .
# Then re-run with the printed --approve <fingerprint>
```

---

## Architecture

| File | Responsibility |
| --- | --- |
| `orca-plugin.json` | Manifest format 2 (`trusted-worker`, `engines.orca >= 1.4.300`, HTML sidebar panel, status bar item, commands, minimal capabilities, icon/cover/screenshots). |
| `src/protocol.ts` | Shared TypeScript types, `PluginRequests` / `PluginPanelEvents` contracts, and pure port/slug validation helpers. |
| `src/qr.ts` | Zero-dependency ISO/IEC 18004 QR Code encoder (Versions 1–25, Byte mode, Reed-Solomon ECC L/M) + minimal `node:zlib` PNG encoder. |
| `src/pairing.ts` | Orca CLI resolver (`ORCA_CLI_COMMAND` / `PATH` / macOS bundle fallback), isolated/main env builders, Orca `1.4.326+` JSON & text parsers, `--relay` fallback handling, link/unlink, and shared project sync. |
| `src/process-manager.ts` | Injectable `ProcessRunner` and `InstanceProcessManager` managing child processes, auto-pairing fetch on startup, bounded log ring buffer (150 lines) with ANSI QR redaction, PID persistence, and graceful/SIGKILL shutdown. |
| `src/worker.ts` | `trusted-worker` entry (`activate` / `deactivate`), storage persistence, stale PID reconciliation, non-blocking auto-start, RPC handlers, commands, notifications, and status bar updates. |
| `src/i18n.ts` | Locale-aware bilingual copy (`en` default, `zh` for `zh*` locales). |
| `src/panel.html`, `src/panel.css`, `src/panel.ts` | Zero-dependency sandboxed HTML panel using Orca's `--orca-*` theme variables with live QR rendering, `files.saveAs` PNG export, and `shell.openExternal`. |
| `src/qr.test.ts`, `src/worker.test.ts` | Unit tests covering QR encoding, PNG generation, locale/port validation, auto-fetch pairing, `--relay` fallback, link/unlink, edit validation, and process lifecycle. |

---

## Soft-Isolation Security Boundary

Sub-instances managed by Instance Hub provide **soft profile isolation**, **not** OS-level VM or container sandboxing:

- Each sub-instance runs with an isolated profile directory (`ORCA_USER_DATA_PATH`), server identity (`ORCA_INSTANCE_ID`), pairing credentials, project list, and TCP port.
- All sub-instances still execute under your current OS user account. Any paired device or agent allowed to open terminals on a sub-instance inherits that OS user's filesystem and process permissions.
- `instance-hub` requests only `storage:own`, `notifications:show`, and `workspace:read`, and makes **zero external network requests** from its UI panel.
- Use `--bind 127.0.0.1` for local-only instances, or pair over a private LAN / Tailscale address (`pairingAddress`) or authenticated Orca Relay (`--relay`) rather than exposing ports to untrusted networks.

---

## Development & Verification

Requires Orca `>= 1.4.300` with the `orca` CLI on your `PATH`. Zero `npm install` or build step required:

```sh
orca plugin validate . --json
orca plugin test . --json
orca plugin check . --json
orca plugin inspect . --json
orca plugin release-entry . --json
```

To develop live against your local Orca app:

```sh
orca plugin dev watch .
```

## License

[MIT](./LICENSE) © 2026 [yongnianliu](https://github.com/yongnianliu)
