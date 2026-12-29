import { execFile as nodeExecFile, spawn as nodeSpawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import os from 'node:os'
import {
  buildSubInstanceEnv,
  expandHomeDir,
  fetchPairingInfo,
  linkInstanceToMain,
  parseServeOutputLine,
  resolveOrcaCli,
  syncSharedProjectsToInstance,
  type CliExecResult
} from './pairing.ts'
import {
  MAX_INSTANCE_LOG_LINES,
  type InstanceConfig,
  type InstanceRuntime,
  type PairingInfo,
  type SyncSharedProjectsResult
} from './protocol.ts'

export interface ReadableChunkStream {
  on(event: 'data', listener: (chunk: string | Uint8Array) => void): unknown
}

export interface ManagedChildProcess {
  readonly pid?: number
  readonly stdout?: ReadableChunkStream | null
  readonly stderr?: ReadableChunkStream | null
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown
  on(event: 'error', listener: (err: Error) => void): unknown
  kill(signal?: NodeJS.Signals | number): boolean
}

export interface ProcessRunner {
  spawn(
    command: string,
    args: string[],
    options: { env: Record<string, string>; stdio: ['ignore', 'pipe', 'pipe'] }
  ): ManagedChildProcess
  execFile(
    command: string,
    args: string[],
    options: { env: Record<string, string>; timeoutMs?: number }
  ): Promise<CliExecResult>
  isPidAlive(pid: number): boolean
  killPid(pid: number, signal: NodeJS.Signals): void
  ensureDir(dirPath: string): void
  pathExists(targetPath: string): boolean
}

export function createNodeProcessRunner(): ProcessRunner {
  return {
    spawn(command, args, options) {
      return nodeSpawn(command, args, {
        env: options.env,
        stdio: options.stdio
      })
    },
    execFile(command, args, options) {
      return new Promise((resolve) => {
        nodeExecFile(
          command,
          args,
          {
            env: options.env,
            timeout: options.timeoutMs ?? 20000,
            maxBuffer: 4 * 1024 * 1024
          },
          (error, stdout, stderr) => {
            if (!error) {
              resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), exitCode: 0 })
              return
            }
            const errWithCode = error as NodeJS.ErrnoException & { status?: number }
            const exitCode =
              typeof errWithCode.code === 'number'
                ? errWithCode.code
                : typeof errWithCode.status === 'number'
                  ? errWithCode.status
                  : 1
            resolve({
              stdout: String(stdout ?? ''),
              stderr: String(stderr ?? '') || error.message,
              exitCode
            })
          }
        )
      })
    },
    isPidAlive(pid) {
      if (!Number.isInteger(pid) || pid <= 0) return false
      try {
        process.kill(pid, 0)
        return true
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code
        return code === 'EPERM'
      }
    },
    killPid(pid, signal) {
      process.kill(pid, signal)
    },
    ensureDir(dirPath) {
      mkdirSync(dirPath, { recursive: true })
    },
    pathExists(targetPath) {
      return existsSync(targetPath)
    }
  }
}

export function shouldUseMobilePairingFlag(config: Pick<InstanceConfig, 'bind' | 'pairingAddress'>): boolean {
  const bind = config.bind.trim()
  const hasPairingAddress = Boolean(config.pairingAddress?.trim())
  if (hasPairingAddress) return true
  return bind !== '127.0.0.1' && bind !== '::1'
}

export function buildServeArgs(config: Pick<InstanceConfig, 'port' | 'bind' | 'pairingAddress'>): string[] {
  const args = ['serve', '--port', String(config.port), '--bind', config.bind.trim() || '0.0.0.0']
  const pairingAddress = config.pairingAddress?.trim()
  if (pairingAddress) {
    args.push('--pairing-address', pairingAddress)
  }
  if (shouldUseMobilePairingFlag(config)) {
    args.push('--mobile-pairing')
  }
  args.push('--json')
  return args
}

export interface ProcessManagerOptions {
  runner?: ProcessRunner
  cliCommand?: string
  baseEnv?: Record<string, string | undefined>
  homeDir?: string
  gracefulStopTimeoutMs?: number
  readyFallbackMs?: number
  logLimit?: number
  onStateChange?: () => void
  onUnexpectedExit?: (config: InstanceConfig, runtime: InstanceRuntime) => void
  onPersistPids?: (pids: Record<string, number>) => Promise<void> | void
  log?: (message: string) => void
}

export class InstanceProcessManager {
  private readonly runner: ProcessRunner
  private readonly cliCommand: string
  private readonly baseEnv: Record<string, string | undefined>
  private readonly homeDir: string
  private readonly gracefulStopTimeoutMs: number
  private readonly readyFallbackMs: number
  private readonly logLimit: number
  private readonly onStateChange?: () => void
  private readonly onUnexpectedExit?: (config: InstanceConfig, runtime: InstanceRuntime) => void
  private readonly onPersistPids?: (pids: Record<string, number>) => Promise<void> | void
  private readonly log: (message: string) => void

  private readonly runtimes = new Map<string, InstanceRuntime>()
  private readonly children = new Map<string, ManagedChildProcess>()
  private readonly stoppingIds = new Set<string>()
  private readonly exitWaiters = new Map<string, Array<() => void>>()
  private readonly startupTimers = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(options: ProcessManagerOptions = {}) {
    this.runner = options.runner ?? createNodeProcessRunner()
    this.baseEnv = options.baseEnv ?? process.env
    this.homeDir = options.homeDir ?? os.homedir()
    this.cliCommand =
      options.cliCommand ?? resolveOrcaCli(this.baseEnv, (p) => this.runner.pathExists(p))
    this.gracefulStopTimeoutMs = options.gracefulStopTimeoutMs ?? 2500
    this.readyFallbackMs = options.readyFallbackMs ?? 4000
    this.logLimit = options.logLimit ?? MAX_INSTANCE_LOG_LINES
    this.onStateChange = options.onStateChange
    this.onUnexpectedExit = options.onUnexpectedExit
    this.onPersistPids = options.onPersistPids
    this.log = options.log ?? (() => {})
  }

  getRuntime(id: string): InstanceRuntime {
    const existing = this.runtimes.get(id)
    if (existing) {
      return {
        ...existing,
        logs: [...existing.logs]
      }
    }
    return { status: 'stopped', logs: [] }
  }

  removeRuntime(id: string): void {
    this.clearStartupTimer(id)
    this.runtimes.delete(id)
  }

  getActivePids(): Record<string, number> {
    const out: Record<string, number> = {}
    for (const [id, child] of this.children.entries()) {
      if (typeof child.pid === 'number' && child.pid > 0) {
        out[id] = child.pid
      }
    }
    return out
  }

  async reconcileStalePids(storedPids: Record<string, number>): Promise<string[]> {
    const cleaned: string[] = []
    for (const [instanceId, pid] of Object.entries(storedPids)) {
      if (!Number.isInteger(pid) || pid <= 0) continue
      if (this.runner.isPidAlive(pid)) {
        try {
          this.runner.killPid(pid, 'SIGTERM')
          this.log(`Sent SIGTERM to stale instance ${instanceId} (pid ${pid})`)
          cleaned.push(instanceId)
        } catch (err) {
          this.log(
            `Failed to terminate stale pid ${pid} for ${instanceId}: ${err instanceof Error ? err.message : String(err)}`
          )
        }
      }
    }
    await this.persistPids()
    return cleaned
  }

  async start(config: InstanceConfig): Promise<InstanceRuntime> {
    const current = this.runtimes.get(config.id)
    if (current && (current.status === 'running' || current.status === 'starting')) {
      return this.getRuntime(config.id)
    }

    const resolvedDir = expandHomeDir(config.dataDir, this.homeDir)
    this.runner.ensureDir(resolvedDir)

    const args = buildServeArgs(config)
    const mobileMode = shouldUseMobilePairingFlag(config)
    const env = buildSubInstanceEnv(this.baseEnv, config, {
      forServe: true,
      homeDir: this.homeDir
    })

    const runtime: InstanceRuntime = {
      status: 'starting',
      logs: current ? [...current.logs] : []
    }
    this.runtimes.set(config.id, runtime)
    this.appendLog(config.id, `[instance-hub] Starting: ${this.cliCommand} ${args.join(' ')}`)
    this.emitStateChange()

    let child: ManagedChildProcess
    try {
      child = this.runner.spawn(this.cliCommand, args, {
        env,
        stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      runtime.status = 'error'
      runtime.lastError = `Failed to spawn Orca CLI: ${msg}`
      this.appendLog(config.id, `[error] ${runtime.lastError}`)
      this.emitStateChange()
      this.onUnexpectedExit?.(config, this.getRuntime(config.id))
      return this.getRuntime(config.id)
    }

    this.children.set(config.id, child)
    if (typeof child.pid === 'number' && child.pid > 0) {
      runtime.pid = child.pid
    }

    let settledStartup = false
    let resolveStartup!: (rt: InstanceRuntime) => void
    const startupPromise = new Promise<InstanceRuntime>((resolve) => {
      resolveStartup = resolve
    })

    const finishStartup = () => {
      if (settledStartup) return
      settledStartup = true
      this.clearStartupTimer(config.id)
      resolveStartup(this.getRuntime(config.id))
    }

    const markRunning = () => {
      if (runtime.status !== 'starting') return
      runtime.status = 'running'
      runtime.startedAt = Date.now()
      delete runtime.lastError
      this.emitStateChange()
      finishStartup()

      if (config.sharedProjects.length > 0) {
        void this.syncSharedProjects(config).catch((err) => {
          this.appendLog(
            config.id,
            `[warn] Shared project auto-sync failed: ${err instanceof Error ? err.message : String(err)}`
          )
          this.emitStateChange()
        })
      }
    }

    const handleStream = (stream: ReadableChunkStream | null | undefined, source: 'stdout' | 'stderr') => {
      if (!stream) return
      let buffer = ''
      stream.on('data', (chunk) => {
        const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
        buffer += text
        const lines = buffer.split(/\r?\n/)
        buffer = lines.pop() ?? ''
        for (const line of lines) {
          this.handleOutputLine(config.id, runtime, line, source, mobileMode, markRunning)
        }
      })
    }

    handleStream(child.stdout, 'stdout')
    handleStream(child.stderr, 'stderr')

    const fallbackTimer = setTimeout(() => {
      if (this.children.get(config.id) === child && runtime.status === 'starting') {
        markRunning()
      }
    }, this.readyFallbackMs)
    this.startupTimers.set(config.id, fallbackTimer)

    child.on('error', (err) => {
      this.clearStartupTimer(config.id)
      if (this.children.get(config.id) === child) {
        this.children.delete(config.id)
      }
      const intentional = this.stoppingIds.delete(config.id)
      delete runtime.pid
      delete runtime.startedAt
      if (intentional) {
        runtime.status = 'stopped'
      } else {
        runtime.status = 'error'
        runtime.lastError = err.message
        this.appendLog(config.id, `[error] ${err.message}`)
        this.onUnexpectedExit?.(config, this.getRuntime(config.id))
      }
      void this.persistPids()
      this.emitStateChange()
      this.notifyExitWaiters(config.id)
      finishStartup()
    })

    child.on('exit', (code, signal) => {
      this.clearStartupTimer(config.id)
      if (this.children.get(config.id) === child) {
        this.children.delete(config.id)
      }
      const intentional = this.stoppingIds.delete(config.id)
      delete runtime.pid
      delete runtime.startedAt

      if (intentional) {
        runtime.status = 'stopped'
        this.appendLog(
          config.id,
          `[instance-hub] Stopped (code=${code ?? 'null'}, signal=${signal ?? 'none'})`
        )
      } else {
        const detail = signal ? `signal ${signal}` : `exit code ${code ?? 'unknown'}`
        const lastLog = this.findLastErrorLine(runtime.logs)
        runtime.status = 'error'
        runtime.lastError = lastLog
          ? `Process exited unexpectedly (${detail}): ${lastLog}`
          : `Process exited unexpectedly (${detail})`
        this.appendLog(config.id, `[error] ${runtime.lastError}`)
        this.onUnexpectedExit?.(config, this.getRuntime(config.id))
      }

      void this.persistPids()
      this.emitStateChange()
      this.notifyExitWaiters(config.id)
      finishStartup()
    })

    await this.persistPids()
    this.emitStateChange()

    return startupPromise
  }

  async stop(id: string): Promise<InstanceRuntime> {
    const child = this.children.get(id)
    const runtime = this.runtimes.get(id)

    if (!child) {
      if (runtime) {
        runtime.status = 'stopped'
        delete runtime.pid
        delete runtime.startedAt
        this.emitStateChange()
      }
      return this.getRuntime(id)
    }

    this.stoppingIds.add(id)
    this.clearStartupTimer(id)
    if (runtime) {
      runtime.status = 'stopping'
      this.appendLog(id, '[instance-hub] Stopping instance (SIGTERM)...')
      this.emitStateChange()
    }

    const exited = new Promise<void>((resolve) => {
      const list = this.exitWaiters.get(id) ?? []
      list.push(resolve)
      this.exitWaiters.set(id, list)
    })

    try {
      child.kill('SIGTERM')
    } catch {
      // Process may already be gone.
    }

    const timedOut = await Promise.race([
      exited.then(() => false),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(true), this.gracefulStopTimeoutMs))
    ])

    if (timedOut && this.children.get(id) === child) {
      this.appendLog(id, '[instance-hub] Graceful shutdown timed out; sending SIGKILL')
      try {
        child.kill('SIGKILL')
      } catch {
        // ignore
      }
      await Promise.race([
        exited,
        new Promise<void>((resolve) => setTimeout(resolve, 300))
      ])
      if (this.children.get(id) === child) {
        this.children.delete(id)
        this.stoppingIds.delete(id)
        if (runtime) {
          runtime.status = 'stopped'
          delete runtime.pid
          delete runtime.startedAt
        }
        await this.persistPids()
        this.emitStateChange()
      }
    }

    return this.getRuntime(id)
  }

  async restart(config: InstanceConfig): Promise<InstanceRuntime> {
    await this.stop(config.id)
    return this.start(config)
  }

  async stopAll(): Promise<string[]> {
    const activeIds = Array.from(this.children.keys())
    await Promise.allSettled(activeIds.map((id) => this.stop(id)))
    await this.persistPids()
    return activeIds
  }

  async refreshPairing(config: InstanceConfig, rotate = false): Promise<PairingInfo> {
    const runtime = this.runtimes.get(config.id)
    if (!runtime || runtime.status !== 'running') {
      throw new Error('Instance must be running to fetch pairing information')
    }

    const pairing = await fetchPairingInfo(
      (cmd, args, opts) => this.runner.execFile(cmd, args, opts),
      this.cliCommand,
      this.baseEnv,
      config,
      {
        rotate,
        homeDir: this.homeDir,
        includeMobile: shouldUseMobilePairingFlag(config),
        includeDesktop: true
      }
    )

    if (pairing.browserUrl) runtime.browserUrl = pairing.browserUrl
    if (pairing.mobilePairingUrl) runtime.mobilePairingUrl = pairing.mobilePairingUrl
    if (pairing.desktopPairingCode) runtime.desktopPairingCode = pairing.desktopPairingCode
    this.appendLog(config.id, `[instance-hub] Pairing info ${rotate ? 'rotated' : 'refreshed'}`)
    this.emitStateChange()
    return pairing
  }

  async linkToMain(config: InstanceConfig, envName?: string): Promise<{ linkedEnvName: string }> {
    const runtime = this.runtimes.get(config.id)
    if (!runtime || runtime.status !== 'running') {
      throw new Error('Instance must be running before linking to main Orca')
    }

    let desktopCode = runtime.desktopPairingCode
    if (!desktopCode) {
      const pairing = await fetchPairingInfo(
        (cmd, args, opts) => this.runner.execFile(cmd, args, opts),
        this.cliCommand,
        this.baseEnv,
        config,
        {
          rotate: false,
          homeDir: this.homeDir,
          includeMobile: false,
          includeDesktop: true
        }
      )
      desktopCode = pairing.desktopPairingCode
      if (desktopCode) {
        runtime.desktopPairingCode = desktopCode
      }
    }

    if (!desktopCode) {
      throw new Error('Could not obtain a desktop pairing code from this instance')
    }

    const { linkedEnvName } = await linkInstanceToMain(
      (cmd, args, opts) => this.runner.execFile(cmd, args, opts),
      this.cliCommand,
      this.baseEnv,
      config,
      desktopCode,
      envName
    )
    this.appendLog(config.id, `[instance-hub] Linked into main Orca as "${linkedEnvName}"`)
    this.emitStateChange()
    return { linkedEnvName }
  }

  async syncSharedProjects(config: InstanceConfig): Promise<SyncSharedProjectsResult> {
    const runtime = this.runtimes.get(config.id)
    if (!runtime || runtime.status !== 'running') {
      throw new Error('Instance must be running to sync shared projects')
    }

    const result = await syncSharedProjectsToInstance(
      (cmd, args, opts) => this.runner.execFile(cmd, args, opts),
      this.cliCommand,
      this.baseEnv,
      config,
      {
        pathExists: (p) => this.runner.pathExists(p),
        homeDir: this.homeDir
      }
    )

    this.appendLog(
      config.id,
      `[instance-hub] Shared projects synced=${result.synced.length} skipped=${result.skipped.length} failed=${result.failed.length}`
    )
    this.emitStateChange()
    return result
  }

  private handleOutputLine(
    id: string,
    runtime: InstanceRuntime,
    rawLine: string,
    source: 'stdout' | 'stderr',
    mobileMode: boolean,
    markRunning: () => void
  ): void {
    const line = rawLine.trimEnd()
    if (!line) return

    this.appendLog(id, source === 'stderr' ? `[stderr] ${line}` : line)
    const parsed = parseServeOutputLine(line, { mobileMode })

    let changed = true
    if (parsed.browserUrl) runtime.browserUrl = parsed.browserUrl
    if (parsed.mobilePairingUrl) runtime.mobilePairingUrl = parsed.mobilePairingUrl
    if (parsed.desktopPairingCode) runtime.desktopPairingCode = parsed.desktopPairingCode
    if (parsed.error) runtime.lastError = parsed.error

    if (parsed.ready && runtime.status === 'starting') {
      markRunning()
      changed = false
    }

    if (changed) {
      this.emitStateChange()
    }
  }

  private appendLog(id: string, line: string): void {
    const runtime = this.runtimes.get(id)
    if (!runtime) return
    runtime.logs.push(line)
    if (runtime.logs.length > this.logLimit) {
      runtime.logs.splice(0, runtime.logs.length - this.logLimit)
    }
  }

  private findLastErrorLine(logs: readonly string[]): string | undefined {
    for (let i = logs.length - 1; i >= 0; i -= 1) {
      const line = logs[i]
      if (!line) continue
      if (line.startsWith('[instance-hub]')) continue
      return line.replace(/^\[stderr\]\s*/, '').slice(0, 200)
    }
    return undefined
  }

  private clearStartupTimer(id: string): void {
    const timer = this.startupTimers.get(id)
    if (timer) {
      clearTimeout(timer)
      this.startupTimers.delete(id)
    }
  }

  private notifyExitWaiters(id: string): void {
    const waiters = this.exitWaiters.get(id)
    if (!waiters) return
    this.exitWaiters.delete(id)
    for (const resolve of waiters) {
      resolve()
    }
  }

  private async persistPids(): Promise<void> {
    if (!this.onPersistPids) return
    try {
      await this.onPersistPids(this.getActivePids())
    } catch (err) {
      this.log(`Failed to persist PIDs: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  private emitStateChange(): void {
    this.onStateChange?.()
  }
}
