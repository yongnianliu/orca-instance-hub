import crypto from 'node:crypto'
import os from 'node:os'
import type { JsonValue, OrcaWorkerApi } from 'orca/worker'
import { InstanceProcessManager, type ProcessRunner } from './process-manager.ts'
import {
  allocateNextPort,
  DEFAULT_BIND_ADDRESS,
  DEFAULT_DATA_ROOT_DISPLAY,
  RESERVED_MAIN_ORCA_PORT,
  slugifyInstanceName,
  validatePortCandidate,
  type CreateInstanceInput,
  type InstanceConfig,
  type InstancesSnapshot,
  type InstanceView,
  type MainProjectInfo,
  type UpdateInstanceInput
} from './protocol.ts'

const CONFIGS_STORAGE_KEY = 'instances.configs'
const PIDS_STORAGE_KEY = 'instances.pids'
const STATUS_BAR_ID = 'instances-status'

export interface WorkerRuntimeOptions {
  runner?: ProcessRunner
  cliCommand?: string
  baseEnv?: Record<string, string | undefined>
  homeDir?: string
  gracefulStopTimeoutMs?: number
  readyFallbackMs?: number
  registerSignalHandlers?: boolean
}

let testRuntimeOptions: WorkerRuntimeOptions | undefined

/** Allows unit tests to inject a mock process runner before calling `mountWorker`. */
export function setWorkerRuntimeOptions(options?: WorkerRuntimeOptions): void {
  testRuntimeOptions = options
}

function toJsonValue<T>(value: T): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

function normalizeSharedProjects(paths: readonly string[] | undefined): string[] {
  if (!Array.isArray(paths)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of paths) {
    if (typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

function sanitizeConfig(raw: unknown): InstanceConfig | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || !r.id.trim()) return null
  if (typeof r.name !== 'string' || !r.name.trim()) return null
  if (typeof r.dataDir !== 'string' || !r.dataDir.trim()) return null
  if (typeof r.port !== 'number' || !Number.isInteger(r.port)) return null

  const cfg: InstanceConfig = {
    id: r.id.trim(),
    slug: typeof r.slug === 'string' && r.slug.trim() ? r.slug.trim() : slugifyInstanceName(r.name),
    name: r.name.trim(),
    dataDir: r.dataDir.trim(),
    port: r.port,
    bind: typeof r.bind === 'string' && r.bind.trim() ? r.bind.trim() : DEFAULT_BIND_ADDRESS,
    autoStart: typeof r.autoStart === 'boolean' ? r.autoStart : true,
    mobileRelay: typeof r.mobileRelay === 'boolean' ? r.mobileRelay : false,
    sharedProjects: normalizeSharedProjects(
      Array.isArray(r.sharedProjects) ? (r.sharedProjects as string[]) : undefined
    )
  }
  if (typeof r.pairingAddress === 'string' && r.pairingAddress.trim()) {
    cfg.pairingAddress = r.pairingAddress.trim()
  }
  if (typeof r.linkedEnvName === 'string' && r.linkedEnvName.trim()) {
    cfg.linkedEnvName = r.linkedEnvName.trim()
  }
  return cfg
}

function parseStoredConfigs(value: JsonValue | null): InstanceConfig[] {
  if (!Array.isArray(value)) return []
  const out: InstanceConfig[] = []
  const seenIds = new Set<string>()
  for (const item of value) {
    const cfg = sanitizeConfig(item)
    if (cfg && !seenIds.has(cfg.id)) {
      seenIds.add(cfg.id)
      out.push(cfg)
    }
  }
  return out
}

function parseStoredPids(value: JsonValue | null): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Record<string, number> = {}
  for (const [id, pid] of Object.entries(value)) {
    if (typeof pid === 'number' && Number.isInteger(pid) && pid > 0) {
      out[id] = pid
    }
  }
  return out
}

function makeHostError(code: string, message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string }
  err.code = code
  return err
}

function assertValidPort(
  port: number,
  configs: readonly InstanceConfig[],
  excludeId?: string
): void {
  const check = validatePortCandidate(port, configs, excludeId)
  if (check.ok) return
  if (check.code === 'range') {
    throw makeHostError('invalid_params', 'Port must be an integer between 1024 and 65535')
  }
  if (check.code === 'reserved') {
    throw makeHostError('invalid_params', `Port ${RESERVED_MAIN_ORCA_PORT} is reserved for main Orca`)
  }
  throw makeHostError('conflict', `Port ${port} is already assigned to "${check.conflictName}"`)
}

interface ActiveWorkerState {
  orca: OrcaWorkerApi
  manager: InstanceProcessManager
  configs: InstanceConfig[]
  mainProjects: MainProjectInfo[]
  pendingAutoStart: Promise<void> | null
  signalCleanup: (() => void) | null
  deactivated: boolean
}

let activeState: ActiveWorkerState | null = null

/** Allows tests to await non-blocking auto-start spawned during activate(). */
export async function waitForAutoStart(): Promise<void> {
  if (activeState?.pendingAutoStart) {
    await activeState.pendingAutoStart
  }
}

async function fetchMainProjects(orca: OrcaWorkerApi): Promise<MainProjectInfo[]> {
  if (!orca.host.has('project.list')) return []
  try {
    const res = await orca.host.call('project.list')
    const projects = Array.isArray(res?.projects) ? res.projects : []
    return projects
      .filter((p) => p && typeof p.path === 'string' && (p.hostId === 'local' || p.hostId === null))
      .map((p) => ({
        id: p.id,
        name: p.name,
        kind: p.kind,
        path: p.path,
        hostId: p.hostId
      }))
  } catch (err) {
    orca.log(`Could not read main projects: ${err instanceof Error ? err.message : String(err)}`)
    return []
  }
}

function buildInstanceView(state: ActiveWorkerState, config: InstanceConfig): InstanceView {
  return {
    config: { ...config, sharedProjects: [...config.sharedProjects] },
    runtime: state.manager.getRuntime(config.id)
  }
}

function buildSnapshot(state: ActiveWorkerState): InstancesSnapshot {
  return {
    instances: state.configs.map((cfg) => buildInstanceView(state, cfg)),
    mainProjects: [...state.mainProjects],
    defaultDataRoot: DEFAULT_DATA_ROOT_DISPLAY,
    nextPort: allocateNextPort(state.configs)
  }
}

async function saveConfigs(state: ActiveWorkerState): Promise<void> {
  await state.orca.storage.set(CONFIGS_STORAGE_KEY, toJsonValue(state.configs))
}

function computeStatusBar(state: ActiveWorkerState): {
  text: string
  tone: 'neutral' | 'success' | 'warning'
  tooltip: string
} {
  const total = state.configs.length
  let running = 0
  let errored = 0
  let autoStartTotal = 0
  let autoStartRunning = 0

  for (const cfg of state.configs) {
    const rt = state.manager.getRuntime(cfg.id)
    if (rt.status === 'running') running += 1
    if (rt.status === 'error') errored += 1
    if (cfg.autoStart) {
      autoStartTotal += 1
      if (rt.status === 'running') autoStartRunning += 1
    }
  }

  let tone: 'neutral' | 'success' | 'warning' = 'neutral'
  if (errored > 0) {
    tone = 'warning'
  } else if (running > 0 && (autoStartTotal === 0 || autoStartRunning === autoStartTotal)) {
    tone = 'success'
  }

  const parts = [`Instance Hub: ${running}/${total} running`]
  if (errored > 0) parts.push(`${errored} error`)
  return {
    text: `Instances ${running}/${total}`,
    tone,
    tooltip: parts.join(' · ')
  }
}

function updateStatusBar(state: ActiveWorkerState): void {
  if (state.deactivated) return
  if (!state.orca.host.has('statusBar.update')) return
  const bar = computeStatusBar(state)
  void state.orca.host
    .call('statusBar.update', {
      id: STATUS_BAR_ID,
      text: bar.text,
      tone: bar.tone,
      tooltip: bar.tooltip
    })
    .catch((err) => {
      state.orca.log(`statusBar.update failed: ${err instanceof Error ? err.message : String(err)}`)
    })
}

function broadcastChange(state: ActiveWorkerState): void {
  if (state.deactivated) return
  updateStatusBar(state)
  try {
    state.orca.panels.post('instances.changed', buildSnapshot(state))
  } catch (err) {
    state.orca.log(`panels.post failed: ${err instanceof Error ? err.message : String(err)}`)
  }
}

function findConfigOrThrow(state: ActiveWorkerState, id: string): InstanceConfig {
  const cfg = state.configs.find((c) => c.id === id)
  if (!cfg) {
    throw makeHostError('invalid_params', `Unknown instance id: ${id}`)
  }
  return cfg
}

function uniqueSlug(baseSlug: string, configs: readonly InstanceConfig[]): string {
  const used = new Set(configs.map((c) => c.slug))
  if (!used.has(baseSlug)) return baseSlug
  let idx = 2
  while (used.has(`${baseSlug}-${idx}`)) {
    idx += 1
  }
  return `${baseSlug}-${idx}`
}

async function startAllAutoInternal(
  state: ActiveWorkerState
): Promise<{ startedIds: string[]; failed: { id: string; error: string }[] }> {
  const targets = state.configs.filter((cfg) => {
    if (!cfg.autoStart) return false
    const st = state.manager.getRuntime(cfg.id).status
    return st !== 'running' && st !== 'starting'
  })

  const startedIds: string[] = []
  const failed: { id: string; error: string }[] = []

  await Promise.allSettled(
    targets.map(async (cfg) => {
      try {
        const rt = await state.manager.start(cfg)
        if (rt.status === 'running') {
          startedIds.push(cfg.id)
        } else {
          failed.push({ id: cfg.id, error: rt.lastError ?? `Ended in status ${rt.status}` })
        }
      } catch (err) {
        failed.push({ id: cfg.id, error: err instanceof Error ? err.message : String(err) })
      }
    })
  )

  return { startedIds, failed }
}

async function restartAllRunningInternal(
  state: ActiveWorkerState
): Promise<{ restartedIds: string[]; failed: { id: string; error: string }[] }> {
  const targets = state.configs.filter((cfg) => {
    const st = state.manager.getRuntime(cfg.id).status
    return st === 'running' || st === 'starting'
  })

  const restartedIds: string[] = []
  const failed: { id: string; error: string }[] = []

  await Promise.allSettled(
    targets.map(async (cfg) => {
      try {
        const rt = await state.manager.restart(cfg)
        if (rt.status === 'running') {
          restartedIds.push(cfg.id)
        } else {
          failed.push({ id: cfg.id, error: rt.lastError ?? `Ended in status ${rt.status}` })
        }
      } catch (err) {
        failed.push({ id: cfg.id, error: err instanceof Error ? err.message : String(err) })
      }
    })
  )

  return { restartedIds, failed }
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  if (activeState && !activeState.deactivated) {
    await deactivate()
  }

  const opts = testRuntimeOptions ?? {}
  const homeDir = opts.homeDir ?? os.homedir()

  const storedConfigsRaw = await orca.storage.get(CONFIGS_STORAGE_KEY)
  const storedPidsRaw = await orca.storage.get(PIDS_STORAGE_KEY)
  const configs = parseStoredConfigs(storedConfigsRaw)
  const storedPids = parseStoredPids(storedPidsRaw)

  let state!: ActiveWorkerState

  const manager = new InstanceProcessManager({
    runner: opts.runner,
    cliCommand: opts.cliCommand,
    baseEnv: opts.baseEnv,
    homeDir,
    gracefulStopTimeoutMs: opts.gracefulStopTimeoutMs,
    readyFallbackMs: opts.readyFallbackMs,
    log: (msg) => orca.log(msg),
    onStateChange: () => {
      if (state) broadcastChange(state)
    },
    onUnexpectedExit: (config, runtime) => {
      if (!state || state.deactivated) return
      const body = runtime.lastError ?? 'Sub-instance exited unexpectedly.'
      orca.log(`Instance "${config.name}" crashed: ${body}`)
      void orca.host
        .call('notifications.show', {
          title: `Instance Hub: ${config.name} exited`,
          body
        })
        .catch(() => {})
    },
    onPersistPids: async (pids) => {
      if (!state) return
      await orca.storage.set(PIDS_STORAGE_KEY, toJsonValue(pids))
    }
  })

  state = {
    orca,
    manager,
    configs,
    mainProjects: await fetchMainProjects(orca),
    pendingAutoStart: null,
    signalCleanup: null,
    deactivated: false
  }
  activeState = state

  if (Object.keys(storedPids).length > 0) {
    await manager.reconcileStalePids(storedPids)
  }

  if (opts.registerSignalHandlers !== false) {
    const onSignal = () => {
      void deactivate()
    }
    process.on('SIGTERM', onSignal)
    process.on('SIGINT', onSignal)
    state.signalCleanup = () => {
      process.off('SIGTERM', onSignal)
      process.off('SIGINT', onSignal)
    }
  }

  // Register panel RPC handlers
  orca.panels.handle('instances.list', async () => {
    state.mainProjects = await fetchMainProjects(orca)
    return buildSnapshot(state)
  })

  orca.panels.handle('instances.create', async (input: CreateInstanceInput) => {
    const name = input?.name?.trim()
    if (!name) {
      throw makeHostError('invalid_params', 'Instance name is required')
    }
    const slug = uniqueSlug(slugifyInstanceName(input.slug?.trim() || name), state.configs)
    const port = input.port ?? allocateNextPort(state.configs)
    assertValidPort(port, state.configs)

    const bind = input.bind?.trim() || DEFAULT_BIND_ADDRESS
    const dataDir = input.dataDir?.trim() || `${DEFAULT_DATA_ROOT_DISPLAY}/${slug}`
    const config: InstanceConfig = {
      id: crypto.randomUUID(),
      slug,
      name,
      dataDir,
      port,
      bind,
      autoStart: input.autoStart ?? true,
      mobileRelay: Boolean(input.mobileRelay),
      sharedProjects: normalizeSharedProjects(input.sharedProjects)
    }
    if (input.pairingAddress?.trim()) {
      config.pairingAddress = input.pairingAddress.trim()
    }

    state.configs.push(config)
    await saveConfigs(state)
    state.mainProjects = await fetchMainProjects(orca)
    const snapshot = buildSnapshot(state)
    broadcastChange(state)
    return { instance: buildInstanceView(state, config), snapshot }
  })

  orca.panels.handle('instances.update', async (input: UpdateInstanceInput) => {
    const cfg = findConfigOrThrow(state, input.id)
    const prevPort = cfg.port
    const prevBind = cfg.bind
    const prevPairingAddress = cfg.pairingAddress ?? ''
    const prevDataDir = cfg.dataDir
    const prevRelay = Boolean(cfg.mobileRelay)

    if (input.name !== undefined) {
      const nextName = input.name.trim()
      if (!nextName) throw makeHostError('invalid_params', 'Instance name cannot be empty')
      cfg.name = nextName
    }
    if (input.port !== undefined) {
      assertValidPort(input.port, state.configs, cfg.id)
      cfg.port = input.port
    }
    if (input.bind !== undefined) {
      const nextBind = input.bind.trim()
      if (!nextBind) throw makeHostError('invalid_params', 'Bind address cannot be empty')
      cfg.bind = nextBind
    }
    if (input.dataDir !== undefined) {
      const nextDir = input.dataDir.trim()
      if (!nextDir) throw makeHostError('invalid_params', 'Data directory cannot be empty')
      cfg.dataDir = nextDir
    }
    if (input.pairingAddress !== undefined) {
      const trimmed = input.pairingAddress.trim()
      if (trimmed) {
        cfg.pairingAddress = trimmed
      } else {
        delete cfg.pairingAddress
      }
    }
    if (input.autoStart !== undefined) {
      cfg.autoStart = Boolean(input.autoStart)
    }
    if (input.mobileRelay !== undefined) {
      cfg.mobileRelay = Boolean(input.mobileRelay)
    }
    if (input.sharedProjects !== undefined) {
      cfg.sharedProjects = normalizeSharedProjects(input.sharedProjects)
    }

    const runtimeChanged =
      cfg.port !== prevPort ||
      cfg.bind !== prevBind ||
      (cfg.pairingAddress ?? '') !== prevPairingAddress ||
      cfg.dataDir !== prevDataDir

    const rt = state.manager.getRuntime(cfg.id)
    if (runtimeChanged && (rt.status === 'running' || rt.status === 'starting')) {
      state.manager.markPendingRestart(cfg.id)
    } else if (Boolean(cfg.mobileRelay) !== prevRelay && rt.status === 'running') {
      // Relay toggle applies on `orca pair --mobile --relay` without restarting serve.
      void state.manager.refreshPairing(cfg, false).catch((err) => {
        orca.log(`Refresh pairing after relay toggle failed: ${err instanceof Error ? err.message : String(err)}`)
      })
    }

    await saveConfigs(state)
    const snapshot = buildSnapshot(state)
    broadcastChange(state)
    return { instance: buildInstanceView(state, cfg), snapshot }
  })

  orca.panels.handle('instances.delete', async ({ id }) => {
    const index = state.configs.findIndex((c) => c.id === id)
    if (index === -1) {
      return { deleted: false, snapshot: buildSnapshot(state) }
    }
    await state.manager.stop(id)
    state.manager.removeRuntime(id)
    state.configs.splice(index, 1)
    await saveConfigs(state)
    const snapshot = buildSnapshot(state)
    broadcastChange(state)
    return { deleted: true, snapshot }
  })

  orca.panels.handle('instances.start', async ({ id }) => {
    const cfg = findConfigOrThrow(state, id)
    await state.manager.start(cfg)
    const snapshot = buildSnapshot(state)
    return { instance: buildInstanceView(state, cfg), snapshot }
  })

  orca.panels.handle('instances.stop', async ({ id }) => {
    const cfg = findConfigOrThrow(state, id)
    await state.manager.stop(cfg.id)
    const snapshot = buildSnapshot(state)
    return { instance: buildInstanceView(state, cfg), snapshot }
  })

  orca.panels.handle('instances.restart', async ({ id }) => {
    const cfg = findConfigOrThrow(state, id)
    await state.manager.restart(cfg)
    const snapshot = buildSnapshot(state)
    return { instance: buildInstanceView(state, cfg), snapshot }
  })

  orca.panels.handle('instances.startAllAuto', async () => {
    const res = await startAllAutoInternal(state)
    const snapshot = buildSnapshot(state)
    broadcastChange(state)
    return { ...res, snapshot }
  })

  orca.panels.handle('instances.restartAll', async () => {
    const res = await restartAllRunningInternal(state)
    const snapshot = buildSnapshot(state)
    broadcastChange(state)
    return { ...res, snapshot }
  })

  orca.panels.handle('instances.stopAll', async () => {
    const stoppedIds = await state.manager.stopAll()
    const snapshot = buildSnapshot(state)
    broadcastChange(state)
    return { stoppedIds, snapshot }
  })

  orca.panels.handle('instances.refreshPairing', async ({ id, rotate }) => {
    const cfg = findConfigOrThrow(state, id)
    const pairing = await state.manager.refreshPairing(cfg, Boolean(rotate))
    const snapshot = buildSnapshot(state)
    return { instance: buildInstanceView(state, cfg), pairing, snapshot }
  })

  orca.panels.handle('instances.linkToMain', async ({ id, envName }) => {
    const cfg = findConfigOrThrow(state, id)
    const { linkedEnvName } = await state.manager.linkToMain(cfg, envName)
    cfg.linkedEnvName = linkedEnvName
    await saveConfigs(state)
    const snapshot = buildSnapshot(state)
    broadcastChange(state)
    return { instance: buildInstanceView(state, cfg), linkedEnvName, snapshot }
  })

  orca.panels.handle('instances.unlinkFromMain', async ({ id }) => {
    const cfg = findConfigOrThrow(state, id)
    const { unlinkedEnvName } = await state.manager.unlinkFromMain(cfg)
    delete cfg.linkedEnvName
    await saveConfigs(state)
    const snapshot = buildSnapshot(state)
    broadcastChange(state)
    return { instance: buildInstanceView(state, cfg), unlinkedEnvName, snapshot }
  })

  orca.panels.handle('instances.syncSharedProjects', async ({ id }) => {
    const cfg = findConfigOrThrow(state, id)
    const result = await state.manager.syncSharedProjects(cfg)
    const snapshot = buildSnapshot(state)
    return { result, snapshot }
  })

  // Register palette & status bar commands
  orca.commands.register('instance-hub.open', async () => {
    state.mainProjects = await fetchMainProjects(orca)
    broadcastChange(state)
    const bar = computeStatusBar(state)
    return `${bar.tooltip}. Open the Instance Hub panel in the right sidebar to manage instances.`
  })

  orca.commands.register('instance-hub.startAllAuto', async () => {
    const res = await startAllAutoInternal(state)
    broadcastChange(state)
    return `Started ${res.startedIds.length} auto-start instance(s)${res.failed.length > 0 ? `, ${res.failed.length} failed` : ''}.`
  })

  orca.commands.register('instance-hub.restartAll', async () => {
    const res = await restartAllRunningInternal(state)
    broadcastChange(state)
    return `Restarted ${res.restartedIds.length} running instance(s)${res.failed.length > 0 ? `, ${res.failed.length} failed` : ''}.`
  })

  orca.commands.register('instance-hub.stopAll', async () => {
    const stoppedIds = await state.manager.stopAll()
    broadcastChange(state)
    return `Stopped ${stoppedIds.length} managed instance(s).`
  })

  updateStatusBar(state)

  // Non-blocking concurrent auto-start so activate() returns promptly.
  if (state.configs.some((c) => c.autoStart)) {
    state.pendingAutoStart = startAllAutoInternal(state)
      .then(() => {
        if (!state.deactivated) {
          broadcastChange(state)
        }
      })
      .catch((err) => {
        orca.log(`Auto-start failed: ${err instanceof Error ? err.message : String(err)}`)
      })
  }
}

export async function deactivate(): Promise<void> {
  const state = activeState
  if (!state || state.deactivated) return
  state.deactivated = true

  if (state.signalCleanup) {
    state.signalCleanup()
    state.signalCleanup = null
  }

  await state.manager.stopAll()
  try {
    await state.orca.storage.set(PIDS_STORAGE_KEY, {})
  } catch {
    // Ignore storage errors during teardown.
  }

  if (activeState === state) {
    activeState = null
  }
}
