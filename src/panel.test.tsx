import { afterEach, assert, mockHost, mount, test, type TestPanel } from 'orca/testing'
import * as panelModule from './panel.tsx'
import type { InstancesSnapshot, InstanceView } from './protocol.ts'

let panel: TestPanel | undefined

afterEach(async () => {
  if (panel) {
    await panel.unmount()
    panel = undefined
  }
})

function makeSnapshot(instances: InstanceView[]): InstancesSnapshot {
  return {
    instances,
    mainProjects: [
      { id: 'proj-1', name: 'my-app', kind: 'git', path: '/Users/dev/my-app', hostId: 'local' }
    ],
    defaultDataRoot: '~/.orca/instances',
    nextPort: 6801 + instances.length
  }
}

test('renders empty state cleanly with zero errors or refusals', async () => {
  const host = mockHost({
    requests: {
      'instances.list': () => makeSnapshot([])
    }
  })

  panel = await mount(panelModule, { host })
  assert.ok(panel.find({ label: '暂无托管子实例' }))
  assert.ok(panel.find({ text: /0\/0 运行中/ }))
  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.warnings, [])
  assert.deepEqual(panel.refusals, [])
})

test('creates an instance, starts and stops it, and displays/refreshes pairing info', async () => {
  let state: InstanceView[] = []
  const createdPayloads: unknown[] = []
  let linkedCount = 0

  const host = mockHost({
    requests: {
      'instances.list': () => makeSnapshot(state),
      'instances.create': (input) => {
        createdPayloads.push(input)
        const item: InstanceView = {
          config: {
            id: 'inst-1',
            slug: 'mobile-lab',
            name: input.name,
            dataDir: input.dataDir ?? '~/.orca/instances/mobile-lab',
            port: input.port ?? 6801,
            bind: input.bind ?? '0.0.0.0',
            autoStart: input.autoStart ?? true,
            sharedProjects: input.sharedProjects ?? []
          },
          runtime: {
            status: 'stopped',
            logs: []
          }
        }
        state = [...state, item]
        return { instance: item, snapshot: makeSnapshot(state) }
      },
      'instances.start': ({ id }) => {
        state = state.map((item) =>
          item.config.id === id
            ? {
                ...item,
                runtime: {
                  status: 'running',
                  pid: 4242,
                  startedAt: 1735500000000,
                  browserUrl: 'http://192.168.1.10:6801/web',
                  mobilePairingUrl: 'orca://pair?scope=mobile&code=mob-init',
                  logs: ['[instance-hub] Started']
                }
              }
            : item
        )
        const instance = state.find((i) => i.config.id === id)!
        return { instance, snapshot: makeSnapshot(state) }
      },
      'instances.refreshPairing': ({ id }) => {
        state = state.map((item) =>
          item.config.id === id
            ? {
                ...item,
                runtime: {
                  ...item.runtime,
                  mobilePairingUrl: 'orca://pair?scope=mobile&code=mob-refreshed',
                  desktopPairingCode: 'orca://pair?code=desk-refreshed'
                }
              }
            : item
        )
        const instance = state.find((i) => i.config.id === id)!
        return {
          instance,
          pairing: {
            mobilePairingUrl: 'orca://pair?scope=mobile&code=mob-refreshed',
            desktopPairingCode: 'orca://pair?code=desk-refreshed'
          },
          snapshot: makeSnapshot(state)
        }
      },
      'instances.linkToMain': ({ id }) => {
        linkedCount += 1
        state = state.map((item) =>
          item.config.id === id
            ? { ...item, config: { ...item.config, linkedEnvName: 'mobile-lab' } }
            : item
        )
        const instance = state.find((i) => i.config.id === id)!
        return { instance, linkedEnvName: 'mobile-lab', snapshot: makeSnapshot(state) }
      },
      'instances.stop': ({ id }) => {
        state = state.map((item) => {
          if (item.config.id !== id) return item
          const { pid: _pid, startedAt: _startedAt, ...restRuntime } = item.runtime
          return { ...item, runtime: { ...restRuntime, status: 'stopped' } }
        })
        const instance = state.find((i) => i.config.id === id)!
        return { instance, snapshot: makeSnapshot(state) }
      }
    }
  })

  panel = await mount(panelModule, { host })

  // Open create form, type name, pick main project, submit
  await panel.press({ role: 'button', text: '新建实例' })
  await panel.type({ label: '实例名称' }, 'Mobile Lab')
  await panel.toggle({ label: 'my-app' })
  await panel.press({ role: 'button', text: '创建实例' })

  assert.equal(createdPayloads.length, 1)
  assert.ok(panel.find({ text: 'Mobile Lab' }))
  assert.ok(panel.find({ text: '/Users/dev/my-app' }))

  // Start instance
  await panel.press({ label: '启动 Mobile Lab' })
  assert.ok(panel.find({ text: /1\/1 运行中/ }))
  assert.ok(panel.find({ text: 'http://192.168.1.10:6801/web' }))
  assert.ok(panel.find({ text: 'orca://pair?scope=mobile&code=mob-init' }))

  // Open browser URL uses user gesture cleanly
  await panel.press({ role: 'button', text: '打开' })
  assert.equal(host.callsOf('shell.openExternal').length, 1)

  // Refresh pairing info
  await panel.press({ role: 'button', text: '刷新配对码' })
  assert.ok(panel.find({ text: 'orca://pair?scope=mobile&code=mob-refreshed' }))
  assert.ok(panel.find({ text: 'orca://pair?code=desk-refreshed' }))

  // Link to main Orca
  await panel.press({ role: 'button', text: '接入主 Orca' })
  assert.equal(linkedCount, 1)
  assert.ok(panel.find({ role: 'button', text: '更新主 Orca 接入' }))

  // Stop instance
  await panel.press({ label: '停止 Mobile Lab' })
  assert.ok(panel.find({ text: /0\/1 运行中/ }))

  // Receives live worker push updates
  state = state.map((item) => ({
    ...item,
    runtime: { ...item.runtime, status: 'error', lastError: 'Port 6801 already in use' }
  }))
  await panel.post('instances.changed', makeSnapshot(state))
  assert.ok(panel.find({ text: /Port 6801 already in use/ }))

  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.warnings, [])
  assert.deepEqual(panel.refusals, [])
})
