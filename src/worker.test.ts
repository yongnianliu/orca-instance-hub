import { EventEmitter } from 'node:events'
import { afterEach, assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import type { CliExecResult } from './pairing.ts'
import { parsePairCommandOutput, parseServeOutputLine, resolveOrcaCli } from './pairing.ts'
import type { ManagedChildProcess, ProcessRunner } from './process-manager.ts'
import type { InstanceConfig } from './protocol.ts'
import * as main from './worker.ts'
import { setWorkerRuntimeOptions, waitForAutoStart } from './worker.ts'

class FakeStream extends EventEmitter {
  pushLine(line: string): void {
    this.emit('data', `${line}\n`)
  }
}

class FakeChildProcess extends EventEmitter implements ManagedChildProcess {
  readonly pid: number
  readonly stdout = new FakeStream()
  readonly stderr = new FakeStream()
  readonly signals: Array<NodeJS.Signals | number | undefined> = []
  autoExitOnSigterm: boolean
  exited = false

  constructor(pid: number, autoExitOnSigterm = true) {
    super()
    this.pid = pid
    this.autoExitOnSigterm = autoExitOnSigterm
  }

  kill(signal?: NodeJS.Signals | number): boolean {
    this.signals.push(signal)
    if (this.exited) return false
    if (signal === 'SIGKILL' || (signal === 'SIGTERM' && this.autoExitOnSigterm)) {
      queueMicrotask(() => {
        if (!this.exited) {
          this.exited = true
          this.emit('exit', null, typeof signal === 'string' ? signal : 'SIGTERM')
        }
      })
    }
    return true
  }

  crash(code = 1, stderrLine?: string): void {
    if (stderrLine) {
      this.stderr.pushLine(stderrLine)
    }
    if (!this.exited) {
      this.exited = true
      this.emit('exit', code, null)
    }
  }
}

interface SpawnCall {
  command: string
  args: string[]
  env: Record<string, string>
  child: FakeChildProcess
}

interface ExecCall {
  command: string
  args: string[]
  env: Record<string, string>
}

function createMockRunner(options?: {
  alivePids?: number[]
  existingPaths?: string[]
  autoExitOnSigterm?: boolean
  onSpawn?: (call: SpawnCall) => void
  onExec?: (call: ExecCall) => CliExecResult
}) {
  let nextPid = 41000
  const alive = new Set(options?.alivePids ?? [])
  const existing = new Set(options?.existingPaths ?? [])
  const spawned: SpawnCall[] = []
  const executed: ExecCall[] = []
  const createdDirs: string[] = []
  const killedPids: Array<{ pid: number; signal: NodeJS.Signals }> = []

  const runner: ProcessRunner = {
    spawn(command, args, spawnOpts) {
      const child = new FakeChildProcess(nextPid++, options?.autoExitOnSigterm ?? true)
      const call: SpawnCall = { command, args, env: spawnOpts.env, child }
      spawned.push(call)
      if (options?.onSpawn) {
        options.onSpawn(call)
      } else {
        const portIdx = args.indexOf('--port')
        const port = portIdx >= 0 ? args[portIdx + 1] : '6801'
        queueMicrotask(() => {
          child.stdout.pushLine(
            JSON.stringify({
              event: 'ready',
              browserUrl: `http://127.0.0.1:${port}/web`,
              mobilePairingUrl: `orca://pair?scope=mobile&code=mob-${port}`
            })
          )
        })
      }
      return child
    },
    async execFile(command, args, execOpts) {
      const call: ExecCall = { command, args, env: execOpts.env }
      executed.push(call)
      if (options?.onExec) {
        return options.onExec(call)
      }
      if (args[0] === 'pair' && args.includes('--mobile')) {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              pairingUrl: 'orca://pair?scope=mobile&code=fresh-mobile',
              browserUrl: 'http://192.168.1.20:6801/web'
            }
          }),
          stderr: '',
          exitCode: 0
        }
      }
      if (args[0] === 'pair') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              pairingCode: 'orca://pair?code=desktop-access-123'
            }
          }),
          stderr: '',
          exitCode: 0
        }
      }
      if (args[0] === 'environment' && args[1] === 'add') {
        return {
          stdout: JSON.stringify({ ok: true, result: { saved: true } }),
          stderr: '',
          exitCode: 0
        }
      }
      if (args[0] === 'repo' && args[1] === 'add') {
        return {
          stdout: JSON.stringify({ ok: true }),
          stderr: '',
          exitCode: 0
        }
      }
      return { stdout: '{}', stderr: '', exitCode: 0 }
    },
    isPidAlive(pid) {
      return alive.has(pid)
    },
    killPid(pid, signal) {
      killedPids.push({ pid, signal })
      alive.delete(pid)
    },
    ensureDir(dirPath) {
      createdDirs.push(dirPath)
      existing.add(dirPath)
    },
    pathExists(targetPath) {
      return existing.has(targetPath)
    }
  }

  return { runner, spawned, executed, createdDirs, killedPids }
}

let activeWorker: TestWorker | undefined

afterEach(async () => {
  if (activeWorker) {
    await activeWorker.deactivate()
    activeWorker = undefined
  }
  setWorkerRuntimeOptions(undefined)
})

test('reconciles stale PIDs, auto-starts enabled instances, syncs projects, and updates status bar', async () => {
  const initialConfigs: InstanceConfig[] = [
    {
      id: 'inst-auto',
      slug: 'mobile-lab',
      name: 'Mobile Lab',
      dataDir: '~/.orca/instances/mobile-lab',
      port: 6801,
      bind: '0.0.0.0',
      autoStart: true,
      sharedProjects: ['/projects/alpha', '/projects/notes']
    },
    {
      id: 'inst-manual',
      slug: 'sandbox',
      name: 'Sandbox',
      dataDir: '~/.orca/instances/sandbox',
      port: 6802,
      bind: '127.0.0.1',
      autoStart: false,
      sharedProjects: []
    }
  ]

  const mock = createMockRunner({
    alivePids: [99111],
    existingPaths: ['/projects/alpha', '/projects/alpha/.git', '/projects/notes']
  })

  setWorkerRuntimeOptions({
    runner: mock.runner,
    cliCommand: '/mock/bin/orca',
    baseEnv: { PATH: '/usr/bin', ORCA_USER_DATA_PATH: '/main/orca/data' },
    homeDir: '/Users/tester',
    gracefulStopTimeoutMs: 100,
    readyFallbackMs: 200,
    registerSignalHandlers: false
  })

  const host = mockHost({
    storage: {
      'instances.configs': JSON.parse(JSON.stringify(initialConfigs)),
      'instances.pids': { 'inst-stale': 99111 }
    },
    results: {
      'project.list': {
        projects: [
          { id: 'p1', name: 'alpha', kind: 'git', hostId: 'local', path: '/projects/alpha' },
          { id: 'p2', name: 'remote-repo', kind: 'git', hostId: 'ssh:box', path: '/srv/repo' }
        ],
        truncated: false
      }
    }
  })

  activeWorker = await mountWorker(main, { host })
  await waitForAutoStart()

  // Stale PID was cleaned up with SIGTERM
  assert.deepEqual(mock.killedPids, [{ pid: 99111, signal: 'SIGTERM' }])

  // Only the autoStart instance was spawned
  assert.equal(mock.spawned.length, 1)
  const spawn = mock.spawned[0]!
  assert.equal(spawn.command, '/mock/bin/orca')
  assert.deepEqual(spawn.args, [
    'serve',
    '--port',
    '6801',
    '--bind',
    '0.0.0.0',
    '--mobile-pairing',
    '--json'
  ])
  assert.equal(spawn.env.ORCA_USER_DATA_PATH, '/Users/tester/.orca/instances/mobile-lab')
  assert.equal(spawn.env.ORCA_INSTANCE_ID, 'inst-auto')
  assert.equal(spawn.env.ORCA_SERVE_RUNTIME, 'orcad')

  // Snapshot reflects running auto-start instance and only local main projects
  const snap = await activeWorker.request('instances.list')
  assert.equal(snap.instances.length, 2)
  assert.equal(snap.instances[0]!.runtime.status, 'running')
  assert.equal(snap.instances[0]!.runtime.browserUrl, 'http://127.0.0.1:6801/web')
  assert.equal(snap.instances[0]!.runtime.mobilePairingUrl, 'orca://pair?scope=mobile&code=mob-6801')
  assert.equal(snap.instances[1]!.runtime.status, 'stopped')
  assert.equal(snap.mainProjects.length, 1)
  assert.equal(snap.mainProjects[0]!.path, '/projects/alpha')

  // Auto-synced shared projects with git/folder detection
  await new Promise((r) => setTimeout(r, 20))
  const repoAddCalls = mock.executed.filter((c) => c.args[0] === 'repo' && c.args[1] === 'add')
  assert.equal(repoAddCalls.length, 2)
  assert.deepEqual(repoAddCalls[0]!.args, ['repo', 'add', '--path', '/projects/alpha', '--kind', 'git', '--json'])
  assert.deepEqual(repoAddCalls[1]!.args, ['repo', 'add', '--path', '/projects/notes', '--kind', 'folder', '--json'])
  assert.equal(repoAddCalls[0]!.env.ORCA_USER_DATA_PATH, '/Users/tester/.orca/instances/mobile-lab')

  // Status bar updated to success (1/2 running, all auto-start running)
  const statusCalls = host.callsOf('statusBar.update') as Array<{ text?: string; tone?: string }>
  const lastStatus = statusCalls[statusCalls.length - 1]
  assert.equal(lastStatus?.text, 'Instances 1/2')
  assert.equal(lastStatus?.tone, 'success')

  // Active PID persisted
  assert.deepEqual(host.data().storage['instances.pids'], { 'inst-auto': spawn.child.pid })
  assert.deepEqual(activeWorker.refusals, [])
})

test('handles CRUD, start/stop/restart, crash notifications, and graceful/SIGKILL shutdown', async () => {
  const mock = createMockRunner({ autoExitOnSigterm: true })
  setWorkerRuntimeOptions({
    runner: mock.runner,
    cliCommand: '/mock/bin/orca',
    homeDir: '/Users/tester',
    gracefulStopTimeoutMs: 60,
    readyFallbackMs: 200,
    registerSignalHandlers: false
  })

  const host = mockHost({
    results: { 'project.list': { projects: [], truncated: false } }
  })
  activeWorker = await mountWorker(main, { host })

  // Create instance (port auto-allocated to 6801)
  const created = await activeWorker.request('instances.create', {
    name: 'Dev Box',
    autoStart: false
  })
  const id = created.instance.config.id
  assert.equal(created.instance.config.slug, 'dev-box')
  assert.equal(created.instance.config.port, 6801)
  assert.equal(created.instance.config.dataDir, '~/.orca/instances/dev-box')

  // Reserved port 6768 and duplicate port rejected
  await assert.rejects(
    () => activeWorker!.request('instances.create', { name: 'Bad', port: 6768 }),
    /reserved/i
  )
  await assert.rejects(
    () => activeWorker!.request('instances.create', { name: 'Dup', port: 6801 }),
    /already assigned/i
  )

  // Start -> Restart -> Stop
  const started = await activeWorker.request('instances.start', { id })
  assert.equal(started.instance.runtime.status, 'running')
  const firstChild = mock.spawned[0]!.child

  const restarted = await activeWorker.request('instances.restart', { id })
  assert.equal(restarted.instance.runtime.status, 'running')
  assert.deepEqual(firstChild.signals, ['SIGTERM'])
  const secondChild = mock.spawned[1]!.child

  // Simulate unexpected crash
  secondChild.crash(137, 'Fatal: port bind error')
  await new Promise((r) => setTimeout(r, 15))

  const afterCrash = await activeWorker.request('instances.list')
  assert.equal(afterCrash.instances[0]!.runtime.status, 'error')
  assert.match(afterCrash.instances[0]!.runtime.lastError ?? '', /exit code 137/)

  // Notification fired & status bar turned warning
  const notifs = host.callsOf('notifications.show') as Array<{ title: string; body?: string }>
  assert.equal(notifs.length, 1)
  assert.match(notifs[0]!.title, /Dev Box/)
  const statusCalls = host.callsOf('statusBar.update') as Array<{ tone?: string }>
  assert.equal(statusCalls[statusCalls.length - 1]?.tone, 'warning')

  // Start a stubborn process that ignores SIGTERM to test SIGKILL fallback on deactivate()
  mock.spawned.length = 0
  setWorkerRuntimeOptions(undefined)
  await activeWorker.request('instances.start', { id })
  const stubbornChild = mock.spawned[0]!.child
  stubbornChild.autoExitOnSigterm = false

  await activeWorker.deactivate()
  activeWorker = undefined

  assert.ok(stubbornChild.signals.includes('SIGTERM'))
  assert.ok(stubbornChild.signals.includes('SIGKILL'))
  assert.deepEqual(host.data().storage['instances.pids'], {})
})

test('refreshes/rotates pairing, links one-way to main Orca, syncs projects idempotently, and runs commands', async () => {
  const mock = createMockRunner({
    existingPaths: ['/work/repo-a', '/work/repo-a/.git', '/work/existing-dir'],
    onExec(call) {
      if (call.args[0] === 'pair' && call.args.includes('--mobile')) {
        const rotated = call.args.includes('--rotate')
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              pairingUrl: rotated ? 'orca://pair?scope=mobile&code=rot-9' : 'orca://pair?scope=mobile&code=mob-1',
              browserUrl: 'http://100.64.1.5:6801/web'
            }
          }),
          stderr: '',
          exitCode: 0
        }
      }
      if (call.args[0] === 'pair') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: { pairingCode: 'orca://pair?code=desk-xyz' }
          }),
          stderr: '',
          exitCode: 0
        }
      }
      if (call.args[0] === 'environment' && call.args[1] === 'add') {
        return { stdout: JSON.stringify({ ok: true }), stderr: '', exitCode: 0 }
      }
      if (call.args[0] === 'repo' && call.args[1] === 'add') {
        const pathArg = call.args[call.args.indexOf('--path') + 1]
        if (pathArg === '/work/existing-dir') {
          return {
            stdout: JSON.stringify({ ok: false, error: { message: 'Project already exists' } }),
            stderr: '',
            exitCode: 1
          }
        }
        return { stdout: JSON.stringify({ ok: true }), stderr: '', exitCode: 0 }
      }
      return { stdout: '{}', stderr: '', exitCode: 0 }
    }
  })

  setWorkerRuntimeOptions({
    runner: mock.runner,
    cliCommand: '/mock/bin/orca',
    baseEnv: {
      PATH: '/usr/bin',
      ORCA_USER_DATA_PATH: '/some/overridden/path',
      ORCA_INSTANCE_ID: 'overridden-id'
    },
    homeDir: '/Users/tester',
    gracefulStopTimeoutMs: 50,
    readyFallbackMs: 200,
    registerSignalHandlers: false
  })

  const host = mockHost({
    results: { 'project.list': { projects: [], truncated: false } }
  })
  activeWorker = await mountWorker(main, { host })

  const created = await activeWorker.request('instances.create', {
    name: 'Team Runner',
    pairingAddress: '100.64.1.5',
    autoStart: true,
    sharedProjects: ['/work/repo-a', '/work/existing-dir', '/work/missing']
  })
  const id = created.instance.config.id

  // Command startAllAuto starts it
  const startMsg = await activeWorker.command('instance-hub.startAllAuto')
  assert.match(String(startMsg), /Started 1/)

  // Refresh & rotate pairing
  const refreshed = await activeWorker.request('instances.refreshPairing', { id, rotate: true })
  assert.equal(refreshed.pairing.mobilePairingUrl, 'orca://pair?scope=mobile&code=rot-9')
  assert.equal(refreshed.pairing.desktopPairingCode, 'orca://pair?code=desk-xyz')
  assert.equal(refreshed.instance.runtime.browserUrl, 'http://100.64.1.5:6801/web')

  // Link one-way into main Orca (must strip ORCA_USER_DATA_PATH & ORCA_INSTANCE_ID!)
  const linked = await activeWorker.request('instances.linkToMain', { id, envName: 'team-runner' })
  assert.equal(linked.linkedEnvName, 'team-runner')
  assert.equal(linked.instance.config.linkedEnvName, 'team-runner')

  const envAddCall = mock.executed.find((c) => c.args[0] === 'environment' && c.args[1] === 'add')
  assert.ok(envAddCall)
  assert.deepEqual(envAddCall!.args, [
    'environment',
    'add',
    '--name',
    'team-runner',
    '--pairing-code',
    'orca://pair?code=desk-xyz',
    '--json'
  ])
  assert.equal(envAddCall!.env.ORCA_USER_DATA_PATH, undefined)
  assert.equal(envAddCall!.env.ORCA_INSTANCE_ID, undefined)

  // Explicit shared project sync reports synced, skipped, and failed cleanly
  const syncRes = await activeWorker.request('instances.syncSharedProjects', { id })
  assert.deepEqual(syncRes.result.synced, ['/work/repo-a'])
  assert.deepEqual(syncRes.result.skipped, ['/work/existing-dir'])
  assert.equal(syncRes.result.failed.length, 1)
  assert.equal(syncRes.result.failed[0]!.path, '/work/missing')

  // Commands open & stopAll work
  const openMsg = await activeWorker.command('instance-hub.open')
  assert.match(String(openMsg), /1\/1 running/)
  const stopMsg = await activeWorker.command('instance-hub.stopAll')
  assert.match(String(stopMsg), /Stopped 1/)

  assert.deepEqual(activeWorker.refusals, [])
})

test('CLI resolution and pairing output parsers handle JSON and plain text fallbacks', () => {
  assert.equal(
    resolveOrcaCli({ ORCA_CLI_COMMAND: '/custom/orca' }, () => false, 'darwin'),
    '/custom/orca'
  )
  assert.equal(
    resolveOrcaCli(
      { PATH: '/empty' },
      (p) => p === '/Applications/Orca.app/Contents/Resources/bin/orca',
      'darwin'
    ),
    '/Applications/Orca.app/Contents/Resources/bin/orca'
  )

  const textServe = parseServeOutputLine(
    'Listening on 0.0.0.0:6801 browser=http://192.168.1.5:6801/web mobile=orca://pair?scope=mobile&code=abc',
    { mobileMode: true }
  )
  assert.equal(textServe.ready, true)
  assert.equal(textServe.browserUrl, 'http://192.168.1.5:6801/web')
  assert.equal(textServe.mobilePairingUrl, 'orca://pair?scope=mobile&code=abc')

  const textPair = parsePairCommandOutput('Access link: orca://pair?code=desktop-fallback-99', 'desktop')
  assert.equal(textPair.desktopPairingCode, 'orca://pair?code=desktop-fallback-99')
})
