// Shared panel <-> worker contract and pure helpers (no Node imports; panel imports this too).

export type InstanceStatus = 'stopped' | 'starting' | 'running' | 'stopping' | 'error'

export interface InstanceConfig {
  id: string
  slug: string
  name: string
  dataDir: string
  port: number
  bind: string
  pairingAddress?: string
  autoStart: boolean
  sharedProjects: string[]
  linkedEnvName?: string
}

export interface InstanceRuntime {
  status: InstanceStatus
  pid?: number
  startedAt?: number
  lastError?: string
  browserUrl?: string
  mobilePairingUrl?: string
  desktopPairingCode?: string
  logs: string[]
}

export interface InstanceView {
  config: InstanceConfig
  runtime: InstanceRuntime
}

export interface MainProjectInfo {
  id: string
  name: string
  kind: 'git' | 'folder'
  path: string
  hostId: string | null
}

export interface InstancesSnapshot {
  instances: InstanceView[]
  mainProjects: MainProjectInfo[]
  defaultDataRoot: string
  nextPort: number
}

export interface CreateInstanceInput {
  name: string
  slug?: string
  dataDir?: string
  port?: number
  bind?: string
  pairingAddress?: string
  autoStart?: boolean
  sharedProjects?: string[]
}

export interface UpdateInstanceInput {
  id: string
  name?: string
  dataDir?: string
  port?: number
  bind?: string
  pairingAddress?: string
  autoStart?: boolean
  sharedProjects?: string[]
}

export interface PairingInfo {
  browserUrl?: string
  mobilePairingUrl?: string
  desktopPairingCode?: string
}

export interface SyncSharedProjectsResult {
  synced: string[]
  skipped: string[]
  failed: { path: string; error: string }[]
}

export const DEFAULT_BASE_PORT = 6801
export const RESERVED_MAIN_ORCA_PORT = 6768
export const DEFAULT_BIND_ADDRESS = '0.0.0.0'
export const DEFAULT_DATA_ROOT_DISPLAY = '~/.orca/instances'
export const MAX_INSTANCE_LOG_LINES = 150

export function slugifyInstanceName(name: string): string {
  const cleaned = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return cleaned || 'instance'
}

export function allocateNextPort(
  configs: readonly Pick<InstanceConfig, 'port'>[],
  basePort = DEFAULT_BASE_PORT
): number {
  const used = new Set<number>([RESERVED_MAIN_ORCA_PORT])
  for (const cfg of configs) {
    if (Number.isInteger(cfg.port) && cfg.port > 0) {
      used.add(cfg.port)
    }
  }
  let candidate = Math.max(1024, basePort)
  while (used.has(candidate) && candidate < 65535) {
    candidate += 1
  }
  return candidate
}

declare module 'orca' {
  interface PluginRequests {
    'instances.list': { output: InstancesSnapshot }
    'instances.create': {
      input: CreateInstanceInput
      output: { instance: InstanceView; snapshot: InstancesSnapshot }
    }
    'instances.update': {
      input: UpdateInstanceInput
      output: { instance: InstanceView; snapshot: InstancesSnapshot }
    }
    'instances.delete': {
      input: { id: string }
      output: { deleted: boolean; snapshot: InstancesSnapshot }
    }
    'instances.start': {
      input: { id: string }
      output: { instance: InstanceView; snapshot: InstancesSnapshot }
    }
    'instances.stop': {
      input: { id: string }
      output: { instance: InstanceView; snapshot: InstancesSnapshot }
    }
    'instances.restart': {
      input: { id: string }
      output: { instance: InstanceView; snapshot: InstancesSnapshot }
    }
    'instances.startAllAuto': {
      output: {
        startedIds: string[]
        failed: { id: string; error: string }[]
        snapshot: InstancesSnapshot
      }
    }
    'instances.stopAll': {
      output: { stoppedIds: string[]; snapshot: InstancesSnapshot }
    }
    'instances.refreshPairing': {
      input: { id: string; rotate?: boolean }
      output: { instance: InstanceView; pairing: PairingInfo; snapshot: InstancesSnapshot }
    }
    'instances.linkToMain': {
      input: { id: string; envName?: string }
      output: { instance: InstanceView; linkedEnvName: string; snapshot: InstancesSnapshot }
    }
    'instances.syncSharedProjects': {
      input: { id: string }
      output: { result: SyncSharedProjectsResult; snapshot: InstancesSnapshot }
    }
  }

  interface PluginPanelEvents {
    'instances.changed': InstancesSnapshot
  }
}
