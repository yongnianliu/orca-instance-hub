# Instance Hub (`instance-hub`)

An Orca plugin that manages multiple soft-isolated headless Orca sub-instances (`orca serve`) whose lifecycle automatically follows the main Orca app.

## Features

- **Main-app-tied lifecycle**: Auto-starts configured `autoStart` sub-instances when Orca starts, reconciles stale PIDs on startup, notifies on unexpected crashes, and gracefully terminates (`SIGTERM` with `SIGKILL` fallback) all managed sub-instances when Orca exits or the plugin deactivates.
- **Headless multi-instance isolation**: Each instance gets its own UUID (`ORCA_INSTANCE_ID`), isolated data directory (`ORCA_USER_DATA_PATH`, defaulting to `~/.orca/instances/<slug>`), dedicated port (auto-allocated starting from `6801`, skipping main Orca's `6768`), and runs on `ORCA_SERVE_RUNTIME=orcad` (no extra Electron window or Dock icon on macOS).
- **Pairing & Browser Access**: Displays Browser URL, Mobile Pairing Link (`orca pair --mobile`), and Desktop Pairing Code (`orca pair`), with one-click refresh and rotation.
- **One-way Link into Main Orca**: Registers a running sub-instance into the main Orca app via `orca environment add --name <env> --pairing-code <code>` (using main Orca's environment, without sub-instance env overrides).
- **Shared Projects Sync**: Pick local projects from main Orca (`workspace:read`) or enter paths manually, and idempotently attach them to a sub-instance via `orca repo add` (auto-detecting `git` vs `folder`).
- **Sidebar Panel, Status Bar & Commands**: Compact right-sidebar TSX components panel, live status bar indicator (`Instances X/Y`), and command palette actions (`Focus & Refresh Status`, `Start Auto-Start Instances`, `Stop All Managed Instances`).

## Architecture

| File | Role |
| --- | --- |
| `orca-plugin.json` | Format 2 manifest (`trusted-worker`, `engines.orca >= 1.4.300`, panel, status bar item, commands, minimal capabilities). |
| `src/protocol.ts` | Shared TypeScript types, `declare module 'orca'` panel ↔ worker RPC & push event contracts, and pure port/slug helpers. |
| `src/pairing.ts` | Orca CLI resolution (`ORCA_CLI_COMMAND` / `PATH` / macOS fallback), isolated/main env builders, JSON + text output parsers, pairing fetch/rotate, one-way linking, and project sync. |
| `src/process-manager.ts` | Injectable `ProcessRunner` abstraction and `InstanceProcessManager` for child process lifecycle, bounded log ring buffer (150 lines), PID tracking, and shutdown handling. |
| `src/worker.ts` | `trusted-worker` entry (`activate` / `deactivate`), storage persistence, stale PID reconciliation, non-blocking auto-start, RPC handlers, commands, notifications, and status bar updates. |
| `src/panel.tsx` | Right-sidebar Orca TSX components panel (atoms-based, no DOM globals or React hooks). |
| `src/worker.test.ts` | Worker unit tests via `mountWorker` + mocked `ProcessRunner`. |
| `src/panel.test.tsx` | Panel unit tests via `mount` + `mockHost`. |
| `src/panel.check.ts` | Visual/tree check scenarios (`empty`, `running`, `error`) for `orca plugin check`. |

## Soft-Isolation Security Note

Sub-instances managed by `instance-hub` provide **soft profile isolation**, **not** OS-level VM or container sandboxing:

- Each sub-instance has an independent profile directory (`ORCA_USER_DATA_PATH`), server identity (`ORCA_INSTANCE_ID`), pairing credentials, project list, and port.
- All sub-instances still execute under your current OS user account. Any paired client (or agent) allowed to open terminals on a sub-instance inherits that OS user's filesystem and process permissions.
- `instance-hub` itself runs with the `trusted-worker` execution profile (required to spawn and supervise local `orca serve` processes) and requests only three host capabilities: `storage:own`, `notifications:show`, and `workspace:read`.
- Use `--bind 127.0.0.1` for local-only instances, or pair over a private LAN / Tailscale IP (`--pairing-address`) rather than exposing ports to untrusted networks.

## Development & Verification

Run the built-in Orca plugin toolchain from this directory:

```sh
orca plugin validate . --json
orca plugin test . --json
orca plugin check . --json
orca plugin inspect . --json
```

## Loading & Approving in Orca

Because `instance-hub` is a `trusted-worker` plugin, Orca requires explicit owner approval before loading it:

1. Inspect the plugin's exact capabilities and contributions:
   ```sh
   orca plugin inspect /Users/yongnianliu/orca/projects/instance-hub --json
   ```
2. Load it in dev mode (or install locally). The first call exits with code `3` (`approval_required`) and prints the exact approval fingerprint and command:
   ```sh
   orca plugin dev load /Users/yongnianliu/orca/projects/instance-hub --json
   ```
   Or to install persistently:
   ```sh
   orca plugin install /Users/yongnianliu/orca/projects/instance-hub --json
   ```
3. Review the printed grants and re-run the printed command with `--approve <fingerprint>` when ready.
4. Open the sidebar panel once enabled:
   ```sh
   orca plugin open local.instance-hub --panel instance-hub
   ```
