import { EventEmitter } from 'node:events'
import { afterEach, assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import type { CliExecResult } from './pairing.ts'
import {
  parsePairCommandOutput,
  parseServeOutputLine,
  resolveOrcaCli,
  sanitizeServeLogLine
} from './pairing.ts'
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
              type: 'orca_server_ready',
              schemaVersion: 1,
              boundEndpoint: `ws://0.0.0.0:${port}`,
              advertisedEndpoint: `ws://192.168.1.20:${port}`,
              pairing: {
                available: true,
                scope: 'mobile',
                url: `orca://pair?scope=mobile&code=mob-${port}`,
                webClientUrl: null,
                qr: '█'.repeat(200)
              }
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
              available: true,
              scope: 'mobile',
              pairingUrl: 'orca://pair?scope=mobile&code=fresh-mobile',
              connectionMode: args.includes('--relay') ? 'relay' : 'local-only',
              webClientUrl: null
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
              available: true,
              scope: 'runtime',
              pairingUrl: 'orca://pair?code=desktop-access-123',
              webClientUrl: 'http://192.168.1.20:6801/web-index.html#pairing=demo'
            }
          }),
          stderr: '',
          exitCode: 0
        }
      }
      if (args[0] === 'environment' && (args[1] === 'add' || args[1] === 'rm')) {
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

test('reconciles stale PIDs, auto-starts, auto-fetches QR + pairing + webClientUrl, and syncs projects', async () => {
  const initialConfigs: InstanceConfig[] = [
    {
      id: 'inst-auto',
      slug: 'mobile-lab',
      name: 'Mobile Lab',
      dataDir: '~/.orca/instances/mobile-lab',
      port: 6801,
      bind: '0.0.0.0',
      autoStart: true,
      mobileRelay: false,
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
      mobileRelay: false,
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
  await new Promise((r) => setTimeout(r, 25))

  // Stale PID was cleaned up with SIGTERM
  assert.deepEqual(mock.killedPids, [{ pid: 99111, signal: 'SIGTERM' }])

  // Only the autoStart instance was spawned
  assert.equal(mock.spawned.length, 1)
  const spawn = mock.spawned[0]!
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

  // Snapshot reflects auto-fetched mobile QR PNG, browser webClientUrl, and desktop code
  const snap = await activeWorker.request('instances.list')
  const autoInst = snap.instances[0]!
  assert.equal(autoInst.runtime.status, 'running')
  assert.equal(autoInst.runtime.browserUrl, 'http://192.168.1.20:6801/web-index.html#pairing=demo')
  assert.equal(autoInst.runtime.mobilePairingUrl, 'orca://pair?scope=mobile&code=fresh-mobile')
  assert.ok(autoInst.runtime.mobileQrDataUrl?.startsWith('data:image/png;base64,'))
  assert.equal(autoInst.runtime.mobileConnectionMode, 'local-only')
  assert.equal(autoInst.runtime.desktopPairingCode, 'orca://pair?code=desktop-access-123')
  // ANSI QR in serve stdout was sanitized in logs
  assert.ok(autoInst.runtime.logs.some((l) => l.includes('<ansi-qr-omitted>')))
  // Shared project sync status recorded
  assert.equal(autoInst.runtime.lastProjectSync?.synced, 2)
  assert.equal(autoInst.runtime.lastProjectSync?.failed, 0)

  // Status bar updated to success
  const statusCalls = host.callsOf('statusBar.update') as Array<{ text?: string; tone?: string }>
  const lastStatus = statusCalls[statusCalls.length - 1]
  assert.equal(lastStatus?.text, 'Instances 1/2')
  assert.equal(lastStatus?.tone, 'success')
  assert.deepEqual(activeWorker.refusals, [])
})

test('handles CRUD, edit validation, pendingRestart flag, crash notifications, and SIGKILL fallback', async () => {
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

  const created = await activeWorker.request('instances.create', {
    name: 'Dev Box',
    autoStart: false
  })
  const id = created.instance.config.id
  assert.equal(created.instance.config.port, 6801)

  // Reserved port 6768 & duplicate port rejected
  await assert.rejects(
    () => activeWorker!.request('instances.create', { name: 'Bad', port: 6768 }),
    /reserved/i
  )
  await assert.rejects(
    () => activeWorker!.request('instances.create', { name: 'Dup', port: 6801 }),
    /already assigned/i
  )

  // Start, then edit port -> marks pendingRestart=true
  await activeWorker.request('instances.start', { id })
  const updated = await activeWorker.request('instances.update', { id, port: 6810 })
  assert.equal(updated.instance.config.port, 6810)
  assert.equal(updated.instance.runtime.pendingRestart, true)

  // Restart clears pendingRestart and spawns with new port
  const restarted = await activeWorker.request('instances.restart', { id })
  assert.equal(restarted.instance.runtime.status, 'running')
  assert.equal(restarted.instance.runtime.pendingRestart, undefined)
  assert.ok(mock.spawned[1]!.args.includes('6810'))

  // restartAll command restarts running instances
  const restartAllMsg = await activeWorker.command('instance-hub.restartAll')
  assert.match(String(restartAllMsg), /Restarted 1/)
  const thirdChild = mock.spawned[2]!.child

  // Unexpected crash notifies user
  thirdChild.crash(137, 'Fatal: port bind error')
  await new Promise((r) => setTimeout(r, 15))
  const afterCrash = await activeWorker.request('instances.list')
  assert.equal(afterCrash.instances[0]!.runtime.status, 'error')
  assert.equal(host.callsOf('notifications.show').length, 1)

  // Stubborn child gets SIGKILL on deactivate
  mock.spawned.length = 0
  await activeWorker.request('instances.start', { id })
  const stubbornChild = mock.spawned[0]!.child
  stubbornChild.autoExitOnSigterm = false

  await activeWorker.deactivate()
  activeWorker = undefined
  assert.ok(stubbornChild.signals.includes('SIGTERM'))
  assert.ok(stubbornChild.signals.includes('SIGKILL'))
  assert.deepEqual(host.data().storage['instances.pids'], {})
})

test('supports mobileRelay fallback hint, link & unlink from main Orca, and idempotent project sync', async () => {
  const mock = createMockRunner({
    existingPaths: ['/work/repo-a', '/work/repo-a/.git', '/work/existing-dir'],
    onExec(call) {
      if (call.args[0] === 'pair' && call.args.includes('--mobile') && call.args.includes('--relay')) {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              available: false,
              reason: 'relay_mint_failed',
              guidance: 'Orca Relay needs this host signed in to Orca. Run `orca auth login` here, then retry.',
              relayFailure: { code: 'relay_signed_out' }
            }
          }),
          stderr: '',
          exitCode: 0
        }
      }
      if (call.args[0] === 'pair' && call.args.includes('--mobile')) {
        const rotated = call.args.includes('--rotate')
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              available: true,
              scope: 'mobile',
              pairingUrl: rotated ? 'orca://pair?scope=mobile&code=rot-9' : 'orca://pair?scope=mobile&code=lan-fallback',
              connectionMode: 'local-only',
              webClientUrl: null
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
            result: {
              available: true,
              scope: 'runtime',
              pairingUrl: 'orca://pair?code=desk-xyz',
              webClientUrl: 'http://100.64.1.5:6801/web-index.html#pairing=xyz'
            }
          }),
          stderr: '',
          exitCode: 0
        }
      }
      if (call.args[0] === 'environment' && (call.args[1] === 'add' || call.args[1] === 'rm')) {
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
    mobileRelay: true,
    sharedProjects: ['/work/repo-a', '/work/existing-dir', '/work/missing']
  })
  const id = created.instance.config.id

  await activeWorker.command('instance-hub.startAllAuto')
  await new Promise((r) => setTimeout(r, 25))

  // Refresh with mobileRelay=true gets relay sign-in hint AND falls back to LAN mobile QR
  const refreshed = await activeWorker.request('instances.refreshPairing', { id, rotate: true })
  assert.match(refreshed.pairing.mobilePairingHint ?? '', /orca auth login/i)
  assert.equal(refreshed.pairing.mobilePairingUrl, 'orca://pair?scope=mobile&code=rot-9')
  assert.ok(refreshed.pairing.mobileQrDataUrl?.startsWith('data:image/png;base64,'))
  assert.equal(refreshed.instance.runtime.browserUrl, 'http://100.64.1.5:6801/web-index.html#pairing=xyz')

  // Link & Unlink from main Orca (both strip ORCA_USER_DATA_PATH & ORCA_INSTANCE_ID)
  const linked = await activeWorker.request('instances.linkToMain', { id, envName: 'team-runner' })
  assert.equal(linked.linkedEnvName, 'team-runner')
  const envAddCall = mock.executed.find((c) => c.args[0] === 'environment' && c.args[1] === 'add')
  assert.equal(envAddCall?.env.ORCA_USER_DATA_PATH, undefined)

  const unlinked = await activeWorker.request('instances.unlinkFromMain', { id })
  assert.equal(unlinked.unlinkedEnvName, 'team-runner')
  assert.equal(unlinked.instance.config.linkedEnvName, undefined)
  const envRmCall = mock.executed.find((c) => c.args[0] === 'environment' && c.args[1] === 'rm')
  assert.deepEqual(envRmCall?.args, ['environment', 'rm', '--environment', 'team-runner', '--json'])
  assert.equal(envRmCall?.env.ORCA_USER_DATA_PATH, undefined)

  // Shared projects sync
  const syncRes = await activeWorker.request('instances.syncSharedProjects', { id })
  assert.deepEqual(syncRes.result.synced, ['/work/repo-a'])
  assert.deepEqual(syncRes.result.skipped, ['/work/existing-dir'])
  assert.equal(syncRes.result.failed.length, 1)

  const stopMsg = await activeWorker.command('instance-hub.stopAll')
  assert.match(String(stopMsg), /Stopped 1/)
  assert.deepEqual(activeWorker.refusals, [])
})

test('CLI resolution, output parsers, and ANSI QR log sanitizer handle Orca 1.4.326 formats', () => {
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

  const serveReady = parseServeOutputLine(
    JSON.stringify({
      type: 'orca_server_ready',
      pairing: {
        scope: 'mobile',
        url: 'orca://pair?code=abc123',
        webClientUrl: 'http://192.168.1.5:6801/web-index.html#pairing=abc'
      }
    }),
    { mobileMode: true }
  )
  assert.equal(serveReady.ready, true)
  assert.equal(serveReady.mobilePairingUrl, 'orca://pair?code=abc123')
  assert.equal(serveReady.browserUrl, 'http://192.168.1.5:6801/web-index.html#pairing=abc')

  const sanitized = sanitizeServeLogLine(
    JSON.stringify({ type: 'orca_server_ready', pairing: { qr: '▄'.repeat(200) } })
  )
  assert.ok(sanitized.includes('<ansi-qr-omitted>'))

  const pairDesktop = parsePairCommandOutput(
    JSON.stringify({
      ok: true,
      result: {
        scope: 'runtime',
        pairingUrl: 'orca://pair?code=desk-99',
        webClientUrl: 'http://192.168.1.5:6801/web-index.html#pairing=desk-99'
      }
    }),
    'desktop'
  )
  assert.equal(pairDesktop.desktopPairingCode, 'orca://pair?code=desk-99')
  assert.equal(pairDesktop.browserUrl, 'http://192.168.1.5:6801/web-index.html#pairing=desk-99')
})
