import { defineCheck } from 'orca/testing'
import type { InstancesSnapshot } from './protocol.ts'

const sampleProjects = [
  {
    id: 'proj-main',
    name: 'instance-hub',
    kind: 'git' as const,
    path: '/Users/dev/projects/instance-hub',
    hostId: 'local'
  }
]

const emptySnapshot: InstancesSnapshot = {
  instances: [],
  mainProjects: sampleProjects,
  defaultDataRoot: '~/.orca/instances',
  nextPort: 6801
}

const runningSnapshot: InstancesSnapshot = {
  instances: [
    {
      config: {
        id: 'inst-mobile',
        slug: 'mobile-lab',
        name: 'Mobile Lab',
        dataDir: '~/.orca/instances/mobile-lab',
        port: 6801,
        bind: '0.0.0.0',
        pairingAddress: '100.64.1.20',
        autoStart: true,
        sharedProjects: ['/Users/dev/projects/instance-hub'],
        linkedEnvName: 'mobile-lab'
      },
      runtime: {
        status: 'running',
        pid: 51204,
        startedAt: 1735500000000,
        browserUrl: 'http://100.64.1.20:6801/web',
        mobilePairingUrl: 'orca://pair?scope=mobile&code=sample-mobile',
        desktopPairingCode: 'orca://pair?code=sample-desktop',
        logs: [
          '[instance-hub] Starting: orca serve --port 6801 --bind 0.0.0.0 --pairing-address 100.64.1.20 --mobile-pairing --json',
          '{"event":"ready","port":6801,"browserUrl":"http://100.64.1.20:6801/web"}'
        ]
      }
    },
    {
      config: {
        id: 'inst-sandbox',
        slug: 'sandbox',
        name: 'Sandbox',
        dataDir: '~/.orca/instances/sandbox',
        port: 6802,
        bind: '127.0.0.1',
        autoStart: false,
        sharedProjects: []
      },
      runtime: {
        status: 'stopped',
        logs: []
      }
    }
  ],
  mainProjects: sampleProjects,
  defaultDataRoot: '~/.orca/instances',
  nextPort: 6803
}

const errorSnapshot: InstancesSnapshot = {
  instances: [
    {
      config: {
        id: 'inst-broken',
        slug: 'broken-node',
        name: 'Broken Node',
        dataDir: '~/.orca/instances/broken-node',
        port: 6801,
        bind: '0.0.0.0',
        autoStart: true,
        sharedProjects: []
      },
      runtime: {
        status: 'error',
        lastError: 'Process exited unexpectedly (exit code 3): profile lock already held',
        logs: [
          '[instance-hub] Starting: orca serve --port 6801 --bind 0.0.0.0 --mobile-pairing --json',
          '[stderr] Error: another Orca already serves this profile',
          '[error] Process exited unexpectedly (exit code 3): profile lock already held'
        ]
      }
    }
  ],
  mainProjects: sampleProjects,
  defaultDataRoot: '~/.orca/instances',
  nextPort: 6802
}

export default defineCheck({
  empty: {
    requests: {
      'instances.list': emptySnapshot
    }
  },
  running: {
    requests: {
      'instances.list': runningSnapshot
    }
  },
  error: {
    requests: {
      'instances.list': errorSnapshot
    }
  }
})
