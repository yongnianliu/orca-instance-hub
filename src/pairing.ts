import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { InstanceConfig, PairingInfo, SyncSharedProjectsResult } from './protocol.ts'
import { renderQrPngDataUrl } from './qr.ts'

export const MACOS_ORCA_CLI_FALLBACK = '/Applications/Orca.app/Contents/Resources/bin/orca'

export interface CliExecResult {
  stdout: string
  stderr: string
  exitCode: number
}

export type ExecCliFn = (
  command: string,
  args: string[],
  options: { env: Record<string, string>; timeoutMs?: number }
) => Promise<CliExecResult>

export interface ServeLineParseResult {
  ready?: boolean
  browserUrl?: string
  mobilePairingUrl?: string
  mobileConnectionMode?: string
  desktopPairingCode?: string
  error?: string
}

export function resolveOrcaCli(
  env: Record<string, string | undefined> = process.env,
  pathExists: (filePath: string) => boolean = existsSync,
  platform: NodeJS.Platform = process.platform
): string {
  const configured = env.ORCA_CLI_COMMAND?.trim()
  if (configured) {
    return configured
  }

  const pathVar = env.PATH ?? ''
  if (pathVar) {
    const extList = platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']
    for (const dir of pathVar.split(path.delimiter)) {
      if (!dir) continue
      for (const ext of extList) {
        const candidate = path.join(dir, `orca${ext}`)
        if (pathExists(candidate)) {
          return candidate
        }
      }
    }
  }

  if (platform === 'darwin' && pathExists(MACOS_ORCA_CLI_FALLBACK)) {
    return MACOS_ORCA_CLI_FALLBACK
  }

  return 'orca'
}

export function expandHomeDir(inputPath: string, homeDir: string = os.homedir()): string {
  const trimmed = inputPath.trim()
  if (trimmed === '~') return homeDir
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(homeDir, trimmed.slice(2))
  }
  return trimmed
}

function cleanEnvRecord(baseEnv: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(baseEnv)) {
    if (typeof value === 'string') {
      out[key] = value
    }
  }
  return out
}

export function buildSubInstanceEnv(
  baseEnv: Record<string, string | undefined>,
  config: Pick<InstanceConfig, 'id' | 'dataDir'>,
  options?: { forServe?: boolean; homeDir?: string }
): Record<string, string> {
  const env = cleanEnvRecord(baseEnv)
  delete env.ORCA_ENVIRONMENT
  delete env.ORCA_PAIRING_CODE
  delete env.ORCA_SERVE_RUNTIME

  env.ORCA_USER_DATA_PATH = expandHomeDir(config.dataDir, options?.homeDir)
  env.ORCA_INSTANCE_ID = config.id
  if (options?.forServe) {
    env.ORCA_SERVE_RUNTIME = 'orcad'
  }
  return env
}

export function buildMainOrcaEnv(
  baseEnv: Record<string, string | undefined>
): Record<string, string> {
  const env = cleanEnvRecord(baseEnv)
  delete env.ORCA_USER_DATA_PATH
  delete env.ORCA_INSTANCE_ID
  delete env.ORCA_SERVE_RUNTIME
  delete env.ORCA_ENVIRONMENT
  delete env.ORCA_PAIRING_CODE
  return env
}

function readStringField(obj: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const val = obj[key]
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim()
    }
  }
  return undefined
}

function collectObjects(root: unknown): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  const queue: unknown[] = [root]
  const seen = new Set<unknown>()
  while (queue.length > 0) {
    const curr = queue.shift()
    if (!curr || typeof curr !== 'object' || Array.isArray(curr) || seen.has(curr)) continue
    seen.add(curr)
    const record = curr as Record<string, unknown>
    out.push(record)
    for (const key of [
      'result',
      'data',
      'pairing',
      'mobilePairing',
      'desktopPairing',
      'endpoints',
      'server',
      'relayFailure'
    ]) {
      if (record[key] && typeof record[key] === 'object') {
        queue.push(record[key])
      }
    }
  }
  return out
}

function isHttpUrl(val: string): boolean {
  return /^https?:\/\//i.test(val)
}

function isOrcaLink(val: string): boolean {
  return /^orca:\/\//i.test(val)
}

function isMobileLink(val: string, contextText = ''): boolean {
  const lower = val.toLowerCase()
  return (
    lower.includes('mobile') ||
    lower.includes('scope=mobile') ||
    /\bmobile\b/i.test(contextText)
  )
}

function extractErrorMessage(parsed: unknown): string | undefined {
  if (!parsed || typeof parsed !== 'object') return undefined
  const record = parsed as Record<string, unknown>
  if (record.ok === false || record.error) {
    if (typeof record.error === 'string') return record.error
    if (record.error && typeof record.error === 'object') {
      const errObj = record.error as Record<string, unknown>
      if (typeof errObj.message === 'string') return errObj.message
      if (typeof errObj.code === 'string') return errObj.code
    }
    if (typeof record.message === 'string') return record.message
  }
  return undefined
}

/** Redacts bulky ANSI terminal QR fields from JSON log lines before storing in runtime.logs. */
export function sanitizeServeLogLine(line: string): string {
  const trimmed = line.trim()
  if (trimmed.startsWith('{') && trimmed.endsWith('}') && trimmed.includes('"qr"')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>
      const redact = (node: unknown) => {
        if (!node || typeof node !== 'object' || Array.isArray(node)) return
        const rec = node as Record<string, unknown>
        if (typeof rec.qr === 'string' && rec.qr.length > 64) {
          rec.qr = '<ansi-qr-omitted>'
        }
        for (const val of Object.values(rec)) {
          if (val && typeof val === 'object') redact(val)
        }
      }
      redact(parsed)
      return JSON.stringify(parsed)
    } catch {
      // fall through
    }
  }
  return line.length > 1000 ? `${line.slice(0, 1000)}…` : line
}

export function parseServeOutputLine(
  line: string,
  options?: { mobileMode?: boolean }
): ServeLineParseResult {
  const trimmed = line.trim()
  if (!trimmed) return {}

  const result: ServeLineParseResult = {}

  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>
      const err = extractErrorMessage(parsed)
      if (err) {
        result.error = err
      }

      const objects = collectObjects(parsed)
      for (const obj of objects) {
        if (!result.browserUrl) {
          const browser = readStringField(obj, [
            'webClientUrl',
            'web_client_url',
            'browserUrl',
            'browser_url',
            'webUrl',
            'web_url'
          ])
          if (browser && isHttpUrl(browser)) {
            result.browserUrl = browser
          }
        }
        if (!result.mobilePairingUrl) {
          const mobile = readStringField(obj, [
            'mobilePairingUrl',
            'mobile_pairing_url',
            'mobileUrl',
            'mobileLink'
          ])
          if (mobile) {
            result.mobilePairingUrl = mobile
          }
        }
        if (!result.mobileConnectionMode) {
          const connMode = readStringField(obj, ['connectionMode', 'connection_mode'])
          if (connMode) {
            result.mobileConnectionMode = connMode
          }
        }
        if (!result.desktopPairingCode) {
          const desktop = readStringField(obj, [
            'desktopPairingCode',
            'desktop_pairing_code',
            'runtimePairingUrl',
            'accessLink',
            'access_link'
          ])
          if (desktop) {
            result.desktopPairingCode = desktop
          }
        }

        const genericLink = readStringField(obj, [
          'pairingUrl',
          'pairing_url',
          'pairingCode',
          'pairing_code',
          'link',
          'url',
          'code'
        ])
        if (genericLink) {
          if (isHttpUrl(genericLink) && !result.browserUrl) {
            result.browserUrl = genericLink
          } else if (isOrcaLink(genericLink)) {
            const scope = typeof obj.scope === 'string' ? obj.scope.toLowerCase() : ''
            const kind = typeof obj.kind === 'string' ? obj.kind.toLowerCase() : ''
            if (scope === 'runtime' || scope === 'desktop') {
              if (!result.desktopPairingCode) result.desktopPairingCode = genericLink
            } else if (
              scope === 'mobile' ||
              options?.mobileMode ||
              isMobileLink(genericLink, `${scope} ${kind}`)
            ) {
              if (!result.mobilePairingUrl) result.mobilePairingUrl = genericLink
            } else if (!result.desktopPairingCode) {
              result.desktopPairingCode = genericLink
            }
          }
        }

        const typeName = typeof obj.type === 'string' ? obj.type.toLowerCase() : ''
        const eventName = typeof obj.event === 'string' ? obj.event.toLowerCase() : ''
        const statusName = typeof obj.status === 'string' ? obj.status.toLowerCase() : ''
        if (
          typeName === 'orca_server_ready' ||
          eventName === 'ready' ||
          eventName === 'listening' ||
          eventName === 'started' ||
          statusName === 'ready' ||
          statusName === 'listening' ||
          statusName === 'running' ||
          obj.ok === true ||
          typeof obj.boundEndpoint === 'string' ||
          typeof obj.advertisedEndpoint === 'string' ||
          typeof obj.endpoint === 'string' ||
          typeof obj.port === 'number'
        ) {
          if (!result.error) {
            result.ready = true
          }
        }
      }

      if (result.browserUrl || result.mobilePairingUrl || result.desktopPairingCode) {
        if (!result.error) result.ready = true
      }
      return result
    } catch {
      // Fall through to text regex extraction.
    }
  }

  const httpMatches = trimmed.match(/https?:\/\/[^\s"'<>]+/gi)
  if (httpMatches) {
    for (const raw of httpMatches) {
      const cleaned = raw.replace(/[.,;)]+$/, '')
      if (!result.browserUrl) {
        result.browserUrl = cleaned
      }
    }
  }

  const orcaMatches = trimmed.match(/orca:\/\/[^\s"'<>]+/gi)
  if (orcaMatches) {
    for (const raw of orcaMatches) {
      const cleaned = raw.replace(/[.,;)]+$/, '')
      if (options?.mobileMode || isMobileLink(cleaned, trimmed)) {
        if (!result.mobilePairingUrl) result.mobilePairingUrl = cleaned
      } else if (!result.desktopPairingCode) {
        result.desktopPairingCode = cleaned
      }
    }
  }

  if (
    /listening on|bound endpoint|advertised endpoint|server ready|server started|serving on/i.test(
      trimmed
    ) ||
    Boolean(result.browserUrl || result.mobilePairingUrl || result.desktopPairingCode)
  ) {
    result.ready = true
  }

  return result
}

export function parsePairCommandOutput(stdout: string, mode: 'mobile' | 'desktop'): PairingInfo {
  const info: PairingInfo = {}
  const trimmed = stdout.trim()
  if (!trimmed) return info

  const candidates: unknown[] = []
  try {
    candidates.push(JSON.parse(trimmed))
  } catch {
    const lines = trimmed.split(/\r?\n/)
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i]?.trim()
      if (line && line.startsWith('{') && line.endsWith('}')) {
        try {
          candidates.push(JSON.parse(line))
        } catch {
          // ignore non-json line
        }
      }
    }
  }

  for (const parsed of candidates) {
    const objects = collectObjects(parsed)
    for (const obj of objects) {
      if (!info.browserUrl) {
        const browser = readStringField(obj, [
          'webClientUrl',
          'web_client_url',
          'browserUrl',
          'browser_url',
          'webUrl',
          'web_url'
        ])
        if (browser && isHttpUrl(browser)) {
          info.browserUrl = browser
        }
      }

      if (mode === 'mobile') {
        if (!info.mobileConnectionMode) {
          const connMode = readStringField(obj, ['connectionMode', 'connection_mode'])
          if (connMode) {
            info.mobileConnectionMode = connMode
          }
        }
        if (obj.available === false && !info.mobilePairingHint) {
          const hint =
            readStringField(obj, ['guidance', 'message', 'reason']) ??
            (obj.relayFailure && typeof obj.relayFailure === 'object'
              ? readStringField(obj.relayFailure as Record<string, unknown>, ['message', 'code'])
              : undefined)
          if (hint) {
            info.mobilePairingHint = hint
          }
        }
        if (!info.mobilePairingUrl) {
          const mobile = readStringField(obj, [
            'mobilePairingUrl',
            'mobile_pairing_url',
            'pairingUrl',
            'pairing_url',
            'url',
            'link',
            'code',
            'pairingCode'
          ])
          if (mobile && (isOrcaLink(mobile) || isHttpUrl(mobile))) {
            info.mobilePairingUrl = mobile
          }
        }
      }

      if (mode === 'desktop' && !info.desktopPairingCode) {
        const desktop = readStringField(obj, [
          'desktopPairingCode',
          'pairingCode',
          'pairing_code',
          'accessLink',
          'access_link',
          'pairingUrl',
          'pairing_url',
          'url',
          'link',
          'code'
        ])
        if (desktop) {
          info.desktopPairingCode = desktop
        }
      }
    }
  }

  // Fallback regex scanning across stdout
  const orcaMatch = trimmed.match(/orca:\/\/[^\s"'<>]+/i)
  if (orcaMatch) {
    const link = orcaMatch[0].replace(/[.,;)]+$/, '')
    if (mode === 'mobile' && !info.mobilePairingUrl) {
      info.mobilePairingUrl = link
    }
    if (mode === 'desktop' && !info.desktopPairingCode) {
      info.desktopPairingCode = link
    }
  }

  const httpMatch = trimmed.match(/https?:\/\/[^\s"'<>]+/i)
  if (httpMatch && !info.browserUrl) {
    info.browserUrl = httpMatch[0].replace(/[.,;)]+$/, '')
  }

  return info
}

function summarizeCliError(result: CliExecResult, fallback: string): string {
  const stdoutTrimmed = result.stdout.trim()
  if (stdoutTrimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(stdoutTrimmed)
      const msg = extractErrorMessage(parsed)
      if (msg) return msg
    } catch {
      // ignore
    }
  }
  const stderr = result.stderr.trim()
  if (stderr) return stderr
  if (stdoutTrimmed) return stdoutTrimmed
  return `${fallback} (exit code ${result.exitCode})`
}

export function isLoopbackBind(bind: string): boolean {
  const trimmed = bind.trim()
  return trimmed === '127.0.0.1' || trimmed === '::1' || trimmed === 'localhost'
}

export async function fetchPairingInfo(
  execCli: ExecCliFn,
  cliCommand: string,
  baseEnv: Record<string, string | undefined>,
  config: InstanceConfig,
  options?: {
    rotate?: boolean
    homeDir?: string
    includeMobile?: boolean
    includeDesktop?: boolean
    relay?: boolean
  }
): Promise<PairingInfo> {
  const env = buildSubInstanceEnv(baseEnv, config, { forServe: false, homeDir: options?.homeDir })
  const address = config.pairingAddress?.trim()
  const useRelay = options?.relay ?? Boolean(config.mobileRelay)
  const canUseLanMobile = !isLoopbackBind(config.bind) || Boolean(address)
  const includeMobile = options?.includeMobile ?? (canUseLanMobile || useRelay)
  const includeDesktop = options?.includeDesktop ?? true

  const combined: PairingInfo = {}
  const errors: string[] = []

  if (includeMobile) {
    const mobileArgs = ['pair', '--mobile']
    if (useRelay) mobileArgs.push('--relay')
    if (address) mobileArgs.push('--address', address)
    if (options?.rotate) mobileArgs.push('--rotate')
    mobileArgs.push('--json')

    const res = await execCli(cliCommand, mobileArgs, { env, timeoutMs: 15000 })
    if (res.exitCode === 0) {
      const parsed = parsePairCommandOutput(res.stdout, 'mobile')
      if (parsed.mobilePairingUrl) combined.mobilePairingUrl = parsed.mobilePairingUrl
      if (parsed.mobileConnectionMode) combined.mobileConnectionMode = parsed.mobileConnectionMode
      if (parsed.mobilePairingHint) combined.mobilePairingHint = parsed.mobilePairingHint
      if (parsed.browserUrl) combined.browserUrl = parsed.browserUrl

      // If Relay failed because host is signed out, fall back to LAN mobile QR while keeping the hint!
      if (useRelay && !combined.mobilePairingUrl && canUseLanMobile) {
        const lanArgs = ['pair', '--mobile']
        if (address) lanArgs.push('--address', address)
        if (options?.rotate) lanArgs.push('--rotate')
        lanArgs.push('--json')
        const fallbackRes = await execCli(cliCommand, lanArgs, { env, timeoutMs: 15000 })
        if (fallbackRes.exitCode === 0) {
          const lanParsed = parsePairCommandOutput(fallbackRes.stdout, 'mobile')
          if (lanParsed.mobilePairingUrl) combined.mobilePairingUrl = lanParsed.mobilePairingUrl
          if (lanParsed.mobileConnectionMode) {
            combined.mobileConnectionMode = lanParsed.mobileConnectionMode
          }
          if (lanParsed.browserUrl && !combined.browserUrl) {
            combined.browserUrl = lanParsed.browserUrl
          }
        }
      }
    } else {
      errors.push(`mobile: ${summarizeCliError(res, 'orca pair --mobile failed')}`)
    }
  }

  if (includeDesktop) {
    const desktopArgs = ['pair']
    if (address) desktopArgs.push('--address', address)
    if (options?.rotate) desktopArgs.push('--rotate')
    desktopArgs.push('--json')

    const res = await execCli(cliCommand, desktopArgs, { env, timeoutMs: 15000 })
    if (res.exitCode === 0) {
      const parsed = parsePairCommandOutput(res.stdout, 'desktop')
      if (parsed.desktopPairingCode) combined.desktopPairingCode = parsed.desktopPairingCode
      if (parsed.browserUrl && !combined.browserUrl) combined.browserUrl = parsed.browserUrl
    } else {
      errors.push(`desktop: ${summarizeCliError(res, 'orca pair failed')}`)
    }
  }

  if (combined.mobilePairingUrl) {
    try {
      combined.mobileQrDataUrl = renderQrPngDataUrl(combined.mobilePairingUrl)
    } catch {
      // If payload ever exceeds max QR capacity, leave URL usable without crashing.
    }
  }

  if (
    !combined.mobilePairingUrl &&
    !combined.desktopPairingCode &&
    !combined.browserUrl &&
    !combined.mobilePairingHint &&
    errors.length > 0
  ) {
    throw new Error(errors.join('; '))
  }

  return combined
}

export async function linkInstanceToMain(
  execCli: ExecCliFn,
  cliCommand: string,
  baseEnv: Record<string, string | undefined>,
  config: InstanceConfig,
  pairingCode: string,
  requestedEnvName?: string
): Promise<{ linkedEnvName: string; rawOutput: string }> {
  const linkedEnvName = (requestedEnvName?.trim() || config.linkedEnvName?.trim() || config.slug).trim()
  if (!linkedEnvName) {
    throw new Error('Environment name cannot be empty')
  }
  if (!pairingCode.trim()) {
    throw new Error('Desktop pairing code is required to link instance to main Orca')
  }

  const mainEnv = buildMainOrcaEnv(baseEnv)
  const args = ['environment', 'add', '--name', linkedEnvName, '--pairing-code', pairingCode.trim(), '--json']
  const res = await execCli(cliCommand, args, { env: mainEnv, timeoutMs: 20000 })

  if (res.exitCode !== 0) {
    throw new Error(summarizeCliError(res, 'orca environment add failed'))
  }

  const trimmed = res.stdout.trim()
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed)
      const err = extractErrorMessage(parsed)
      if (err) {
        throw new Error(err)
      }
    } catch (e) {
      if (e instanceof Error && e.message && !e.message.includes('JSON')) {
        throw e
      }
    }
  }

  return { linkedEnvName, rawOutput: trimmed }
}

export async function unlinkInstanceFromMain(
  execCli: ExecCliFn,
  cliCommand: string,
  baseEnv: Record<string, string | undefined>,
  config: InstanceConfig
): Promise<{ unlinkedEnvName: string }> {
  const envName = (config.linkedEnvName?.trim() || config.slug).trim()
  if (!envName) {
    throw new Error('Instance is not linked to main Orca')
  }

  const mainEnv = buildMainOrcaEnv(baseEnv)
  const args = ['environment', 'rm', '--environment', envName, '--json']
  const res = await execCli(cliCommand, args, { env: mainEnv, timeoutMs: 15000 })

  if (res.exitCode !== 0) {
    const errMsg = summarizeCliError(res, 'orca environment rm failed')
    if (!/not found|no such|unknown environment|does not exist/i.test(errMsg)) {
      throw new Error(errMsg)
    }
  }

  return { unlinkedEnvName: envName }
}

export async function syncSharedProjectsToInstance(
  execCli: ExecCliFn,
  cliCommand: string,
  baseEnv: Record<string, string | undefined>,
  config: InstanceConfig,
  options?: {
    pathExists?: (targetPath: string) => boolean
    homeDir?: string
  }
): Promise<SyncSharedProjectsResult> {
  const checkExists = options?.pathExists ?? existsSync
  const env = buildSubInstanceEnv(baseEnv, config, { forServe: false, homeDir: options?.homeDir })

  const synced: string[] = []
  const skipped: string[] = []
  const failed: { path: string; error: string }[] = []

  const uniquePaths = Array.from(
    new Set(config.sharedProjects.map((p) => p.trim()).filter((p) => p.length > 0))
  )

  for (const rawPath of uniquePaths) {
    const resolvedPath = expandHomeDir(rawPath, options?.homeDir)
    if (!checkExists(resolvedPath)) {
      failed.push({ path: rawPath, error: 'Directory does not exist' })
      continue
    }

    const isGit = checkExists(path.join(resolvedPath, '.git'))
    const kind = isGit ? 'git' : 'folder'
    const args = ['repo', 'add', '--path', resolvedPath, '--kind', kind, '--json']

    try {
      const res = await execCli(cliCommand, args, { env, timeoutMs: 15000 })
      if (res.exitCode === 0) {
        synced.push(rawPath)
      } else {
        const errMsg = summarizeCliError(res, 'orca repo add failed')
        if (/already\s+(exists|added|registered|present)|duplicate/i.test(errMsg)) {
          skipped.push(rawPath)
        } else {
          failed.push({ path: rawPath, error: errMsg })
        }
      }
    } catch (err) {
      failed.push({
        path: rawPath,
        error: err instanceof Error ? err.message : String(err)
      })
    }
  }

  return { synced, skipped, failed }
}
