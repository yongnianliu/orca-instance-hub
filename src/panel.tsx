// Instance Hub right-sidebar components panel (Orca TSX components, no DOM, no hooks).
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Card,
  Checkbox,
  Code,
  CodeView,
  Collapsible,
  EmptyState,
  Heading,
  IconButton,
  Input,
  KeyValue,
  plugin,
  read,
  RelativeTime,
  Row,
  Separator,
  set,
  shell,
  Skeleton,
  Stack,
  Switch,
  Text,
  update,
  type PanelContext,
  type Tone
} from 'orca'
import {
  DEFAULT_BIND_ADDRESS,
  DEFAULT_DATA_ROOT_DISPLAY,
  slugifyInstanceName,
  type InstanceConfig,
  type InstancesSnapshot,
  type InstanceStatus,
  type InstanceView
} from './protocol.ts'

const snapshotAtom = atom<InstancesSnapshot | null>(null)
const loadingAtom = atom<boolean>(true)
const busyAtom = atom<boolean>(false)
const selectedIdAtom = atom<string | null>('selectedInstanceId', null, { persist: 'plugin' })
const errorBannerAtom = atom<string | null>(null)
const noticeBannerAtom = atom<string | null>(null)
const confirmDeleteIdAtom = atom<string | null>(null)

// Inline create / edit form atoms
const formModeAtom = atom<'create' | 'edit' | null>(null)
const formEditingIdAtom = atom<string | null>(null)
const formNameAtom = atom<string>('')
const formPortAtom = atom<string>('6801')
const formBindAtom = atom<string>(DEFAULT_BIND_ADDRESS)
const formPairingAddressAtom = atom<string>('')
const formDataDirAtom = atom<string>('')
const formDataDirTouchedAtom = atom<boolean>(false)
const formAutoStartAtom = atom<boolean>(true)
const formSharedProjectsAtom = atom<string[]>([])
const formManualProjectAtom = atom<string>('')
const formErrorAtom = atom<string | null>(null)

function statusTone(status: InstanceStatus): Tone {
  switch (status) {
    case 'running':
      return 'success'
    case 'starting':
    case 'stopping':
      return 'accent'
    case 'error':
      return 'danger'
    default:
      return 'neutral'
  }
}

function statusLabel(status: InstanceStatus): string {
  switch (status) {
    case 'running':
      return '运行中'
    case 'starting':
      return '启动中'
    case 'stopping':
      return '停止中'
    case 'error':
      return '异常'
    default:
      return '已停止'
  }
}

function formatError(err: unknown): string {
  if (err instanceof Error && err.message) return err.message
  return String(err)
}

function applySnapshot(next: InstancesSnapshot): void {
  set(snapshotAtom, next)
  set(loadingAtom, false)
  const currentSelected = read(selectedIdAtom)
  if (!currentSelected || !next.instances.some((item) => item.config.id === currentSelected)) {
    set(selectedIdAtom, next.instances[0]?.config.id ?? null)
  }
}

async function refreshList(signal?: AbortSignal): Promise<void> {
  try {
    const next = await plugin.request('instances.list', undefined, signal ? { signal } : undefined)
    applySnapshot(next)
  } catch (err) {
    set(loadingAtom, false)
    set(errorBannerAtom, `加载实例列表失败：${formatError(err)}`)
  }
}

function openCreateForm(): void {
  const snap = read(snapshotAtom)
  const nextPort = snap?.nextPort ?? 6801
  const dataRoot = snap?.defaultDataRoot ?? DEFAULT_DATA_ROOT_DISPLAY
  set(formModeAtom, 'create')
  set(formEditingIdAtom, null)
  set(formNameAtom, '')
  set(formPortAtom, String(nextPort))
  set(formBindAtom, DEFAULT_BIND_ADDRESS)
  set(formPairingAddressAtom, '')
  set(formDataDirAtom, `${dataRoot}/instance`)
  set(formDataDirTouchedAtom, false)
  set(formAutoStartAtom, true)
  set(formSharedProjectsAtom, [])
  set(formManualProjectAtom, '')
  set(formErrorAtom, null)
  set(errorBannerAtom, null)
}

function openEditForm(config: InstanceConfig): void {
  set(formModeAtom, 'edit')
  set(formEditingIdAtom, config.id)
  set(formNameAtom, config.name)
  set(formPortAtom, String(config.port))
  set(formBindAtom, config.bind)
  set(formPairingAddressAtom, config.pairingAddress ?? '')
  set(formDataDirAtom, config.dataDir)
  set(formDataDirTouchedAtom, true)
  set(formAutoStartAtom, config.autoStart)
  set(formSharedProjectsAtom, [...config.sharedProjects])
  set(formManualProjectAtom, '')
  set(formErrorAtom, null)
  set(errorBannerAtom, null)
}

function closeForm(): void {
  set(formModeAtom, null)
  set(formEditingIdAtom, null)
  set(formErrorAtom, null)
}

function onFormNameChange(value: string): void {
  set(formNameAtom, value)
  if (read(formModeAtom) === 'create' && !read(formDataDirTouchedAtom)) {
    const dataRoot = read(snapshotAtom)?.defaultDataRoot ?? DEFAULT_DATA_ROOT_DISPLAY
    set(formDataDirAtom, `${dataRoot}/${slugifyInstanceName(value)}`)
  }
}

function onFormDataDirChange(value: string): void {
  set(formDataDirTouchedAtom, true)
  set(formDataDirAtom, value)
}

function toggleSharedProject(projectPath: string, checked: boolean): void {
  update(formSharedProjectsAtom, (prev) => {
    if (checked) {
      return prev.includes(projectPath) ? prev : [...prev, projectPath]
    }
    return prev.filter((p) => p !== projectPath)
  })
}

function addManualProject(): void {
  const pathVal = read(formManualProjectAtom).trim()
  if (!pathVal) return
  update(formSharedProjectsAtom, (prev) => (prev.includes(pathVal) ? prev : [...prev, pathVal]))
  set(formManualProjectAtom, '')
}

function removeSharedProject(projectPath: string): void {
  update(formSharedProjectsAtom, (prev) => prev.filter((p) => p !== projectPath))
}

async function runWithBusy(task: () => Promise<void>): Promise<void> {
  set(busyAtom, true)
  set(errorBannerAtom, null)
  try {
    await task()
  } catch (err) {
    set(errorBannerAtom, formatError(err))
  } finally {
    set(busyAtom, false)
  }
}

async function submitForm(): Promise<void> {
  const mode = read(formModeAtom)
  if (!mode) return

  const name = read(formNameAtom).trim()
  if (!name) {
    set(formErrorAtom, '请输入实例名称')
    return
  }

  const portNum = Number.parseInt(read(formPortAtom).trim(), 10)
  if (!Number.isInteger(portNum) || portNum < 1024 || portNum > 65535) {
    set(formErrorAtom, '端口必须为 1024 到 65535 之间的整数')
    return
  }

  const bind = read(formBindAtom).trim() || DEFAULT_BIND_ADDRESS
  const dataDir = read(formDataDirAtom).trim()
  if (!dataDir) {
    set(formErrorAtom, '请填写数据目录')
    return
  }

  const pairingAddress = read(formPairingAddressAtom).trim()
  const autoStart = read(formAutoStartAtom)
  const sharedProjects = read(formSharedProjectsAtom)

  set(formErrorAtom, null)
  await runWithBusy(async () => {
    if (mode === 'create') {
      const payload = {
        name,
        port: portNum,
        bind,
        dataDir,
        autoStart,
        sharedProjects,
        ...(pairingAddress ? { pairingAddress } : {})
      }
      const res = await plugin.request('instances.create', payload)
      applySnapshot(res.snapshot)
      set(selectedIdAtom, res.instance.config.id)
      set(noticeBannerAtom, `已创建实例“${res.instance.config.name}”`)
      closeForm()
    } else {
      const id = read(formEditingIdAtom)
      if (!id) return
      const res = await plugin.request('instances.update', {
        id,
        name,
        port: portNum,
        bind,
        dataDir,
        pairingAddress,
        autoStart,
        sharedProjects
      })
      applySnapshot(res.snapshot)
      set(noticeBannerAtom, `已更新实例“${res.instance.config.name}”配置`)
      closeForm()
    }
  })
}

async function handleStartAllAuto(): Promise<void> {
  await runWithBusy(async () => {
    const res = await plugin.request('instances.startAllAuto')
    applySnapshot(res.snapshot)
    if (res.failed.length > 0) {
      set(
        errorBannerAtom,
        `启动完成：成功 ${res.startedIds.length} 个，失败 ${res.failed.length} 个（${res.failed[0]?.error ?? ''}）`
      )
    } else {
      set(noticeBannerAtom, `已启动 ${res.startedIds.length} 个自动启动实例`)
    }
  })
}

async function handleStopAll(): Promise<void> {
  await runWithBusy(async () => {
    const res = await plugin.request('instances.stopAll')
    applySnapshot(res.snapshot)
    set(noticeBannerAtom, `已停止 ${res.stoppedIds.length} 个托管实例`)
  })
}

async function handleInstanceAction(
  action: 'start' | 'stop' | 'restart',
  id: string
): Promise<void> {
  await runWithBusy(async () => {
    const method =
      action === 'start'
        ? 'instances.start'
        : action === 'stop'
          ? 'instances.stop'
          : 'instances.restart'
    const res = await plugin.request(method, { id })
    applySnapshot(res.snapshot)
    set(selectedIdAtom, id)
    if (res.instance.runtime.status === 'error') {
      set(errorBannerAtom, res.instance.runtime.lastError ?? '实例启动失败')
    } else {
      const verb = action === 'start' ? '启动' : action === 'stop' ? '停止' : '重启'
      set(noticeBannerAtom, `已${verb}“${res.instance.config.name}”`)
    }
  })
}

async function handleRefreshPairing(id: string, rotate: boolean): Promise<void> {
  await runWithBusy(async () => {
    const res = await plugin.request('instances.refreshPairing', { id, rotate })
    applySnapshot(res.snapshot)
    set(noticeBannerAtom, rotate ? '已轮换配对码' : '已刷新配对信息')
  })
}

async function handleLinkToMain(id: string): Promise<void> {
  await runWithBusy(async () => {
    const res = await plugin.request('instances.linkToMain', { id })
    applySnapshot(res.snapshot)
    set(noticeBannerAtom, `已将实例单向接入主 Orca（环境名：${res.linkedEnvName}）`)
  })
}

async function handleSyncProjects(id: string): Promise<void> {
  await runWithBusy(async () => {
    const res = await plugin.request('instances.syncSharedProjects', { id })
    applySnapshot(res.snapshot)
    const { synced, skipped, failed } = res.result
    if (failed.length > 0) {
      set(
        errorBannerAtom,
        `同步完成：新增 ${synced.length}，已存在 ${skipped.length}，失败 ${failed.length}（${failed[0]?.error ?? ''}）`
      )
    } else {
      set(noticeBannerAtom, `共享项目已同步：新增 ${synced.length}，已存在 ${skipped.length}`)
    }
  })
}

async function handleDelete(id: string): Promise<void> {
  await runWithBusy(async () => {
    const res = await plugin.request('instances.delete', { id })
    applySnapshot(res.snapshot)
    set(confirmDeleteIdAtom, null)
    if (res.deleted) {
      set(noticeBannerAtom, '已删除子实例配置')
    }
  })
}

async function handleOpenExternal(url: string): Promise<void> {
  try {
    await shell.openExternal(url)
  } catch (err) {
    set(errorBannerAtom, `无法打开链接：${formatError(err)}`)
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('instances.changed', (next) => {
      applySnapshot(next)
    })
  )
  void refreshList(ctx.signal)
}

function renderForm(snapshot: InstancesSnapshot | null, busy: boolean) {
  const mode = read(formModeAtom)
  if (!mode) return null

  const mainProjects = snapshot?.mainProjects ?? []
  const selectedProjects = read(formSharedProjectsAtom)
  const knownPaths = new Set(mainProjects.map((p) => p.path))
  const customPaths = selectedProjects.filter((p) => !knownPaths.has(p))
  const formError = read(formErrorAtom)

  return (
    <Card title={mode === 'create' ? '新建子实例' : '编辑子实例'}>
      <Stack gap="sm">
        <Input
          label="实例名称"
          placeholder="例如：Mobile Lab"
          value={read(formNameAtom)}
          onChange={onFormNameChange}
        />
        <Row gap="xs">
          <Input
            label="端口"
            placeholder="6801"
            value={read(formPortAtom)}
            onChange={(v) => set(formPortAtom, v)}
          />
          <Input
            label="监听地址"
            placeholder="0.0.0.0"
            value={read(formBindAtom)}
            onChange={(v) => set(formBindAtom, v)}
          />
        </Row>
        <Input
          label="配对地址（可选）"
          placeholder="Tailscale 或 LAN IP，留空自动探测"
          value={read(formPairingAddressAtom)}
          onChange={(v) => set(formPairingAddressAtom, v)}
        />
        <Input
          label="数据目录"
          placeholder="~/.orca/instances/mobile-lab"
          value={read(formDataDirAtom)}
          onChange={onFormDataDirChange}
        />
        <Switch
          label="随主 Orca 自动启动"
          checked={read(formAutoStartAtom)}
          onChange={(checked) => set(formAutoStartAtom, checked)}
        />
        <Separator />
        <Stack gap="xs">
          <Text size="xs" weight="medium">
            共享项目目录
          </Text>
          {mainProjects.length > 0 ? (
            <Stack gap="xs">
              {mainProjects.map((proj) => (
                <Checkbox
                  key={proj.id}
                  label={proj.name}
                  description={proj.path}
                  checked={selectedProjects.includes(proj.path)}
                  onChange={(checked) => toggleSharedProject(proj.path, checked)}
                />
              ))}
            </Stack>
          ) : (
            <Text muted size="xs">
              未检测到主 Orca 本地项目，可手动输入路径。
            </Text>
          )}
          <Row gap="xs" align="end">
            <Input
              label="手动添加路径"
              placeholder="/abs/path/to/project"
              value={read(formManualProjectAtom)}
              onChange={(v) => set(formManualProjectAtom, v)}
              onSubmit={addManualProject}
            />
            <Button size="sm" variant="outline" onPress={addManualProject}>
              添加
            </Button>
          </Row>
          {customPaths.length > 0 && (
            <Stack gap="xs">
              {customPaths.map((p) => (
                <Row key={p} justify="between" align="center" gap="xs">
                  <Code>{p}</Code>
                  <IconButton
                    icon="close"
                    label={`移除 ${p}`}
                    size="xs"
                    variant="ghost"
                    onPress={() => removeSharedProject(p)}
                  />
                </Row>
              ))}
            </Stack>
          )}
        </Stack>
        {formError && (
          <Text tone="danger" size="xs">
            {formError}
          </Text>
        )}
        <Row gap="xs" justify="end">
          <Button size="sm" variant="ghost" disabled={busy} onPress={closeForm}>
            取消
          </Button>
          <Button size="sm" variant="solid" disabled={busy} onPress={submitForm}>
            {mode === 'create' ? '创建实例' : '保存修改'}
          </Button>
        </Row>
      </Stack>
    </Card>
  )
}

function renderInstanceRow(item: InstanceView, isSelected: boolean, busy: boolean) {
  const { config, runtime } = item
  const isRunning = runtime.status === 'running'
  const isActive = isRunning || runtime.status === 'starting'

  return (
    <Box
      key={config.id}
      border={isSelected ? 'accent' : true}
      radius="md"
      padding="sm"
      background={isSelected ? 'card' : 'none'}
      gap="xs"
    >
      <Row justify="between" align="center" gap="xs">
        <Button
          variant="ghost"
          size="sm"
          onPress={() => {
            set(selectedIdAtom, config.id)
            set(confirmDeleteIdAtom, null)
          }}
        >
          {config.name}
        </Button>
        <Badge tone={statusTone(runtime.status)}>{statusLabel(runtime.status)}</Badge>
      </Row>
      <Row justify="between" align="center" gap="xs">
        <Text muted size="xs">
          {`:${config.port} · ${config.bind}${config.autoStart ? ' · 自启' : ''}`}
        </Text>
        <Row gap="xs">
          {!isActive && (
            <IconButton
              key={`start-${config.id}`}
              icon="play"
              label={`启动 ${config.name}`}
              size="xs"
              variant="outline"
              tone="success"
              disabled={busy}
              onPress={() => handleInstanceAction('start', config.id)}
            />
          )}
          {isActive && (
            <IconButton
              key={`stop-${config.id}`}
              icon="stop"
              label={`停止 ${config.name}`}
              size="xs"
              variant="outline"
              tone="danger"
              disabled={busy}
              onPress={() => handleInstanceAction('stop', config.id)}
            />
          )}
          {isRunning && (
            <IconButton
              key={`restart-${config.id}`}
              icon="refresh"
              label={`重启 ${config.name}`}
              size="xs"
              variant="ghost"
              disabled={busy}
              onPress={() => handleInstanceAction('restart', config.id)}
            />
          )}
        </Row>
      </Row>
      {runtime.status === 'error' && runtime.lastError && (
        <Text tone="danger" size="xs" truncate>
          {runtime.lastError}
        </Text>
      )}
    </Box>
  )
}

function renderSelectedDetail(selected: InstanceView, busy: boolean) {
  const { config, runtime } = selected
  const isRunning = runtime.status === 'running'
  const isConfirmingDelete = read(confirmDeleteIdAtom) === config.id

  return (
    <Card title={config.name} description={config.dataDir}>
      <Stack gap="sm">
        {runtime.status === 'error' && (
          <Callout tone="danger" title="实例异常" icon="error">
            <Text size="xs">{runtime.lastError ?? '子实例意外退出'}</Text>
          </Callout>
        )}

        <KeyValue
          label="实例详情"
          items={[
            { label: '状态', value: statusLabel(runtime.status), tone: statusTone(runtime.status) },
            { label: '监听', value: `${config.bind}:${config.port}`, code: true },
            { label: 'PID', value: runtime.pid ? String(runtime.pid) : '-' },
            { label: '自动启动', value: config.autoStart ? '开启' : '关闭' },
            {
              label: '主 Orca 接入',
              value: config.linkedEnvName ? config.linkedEnvName : '未接入',
              tone: config.linkedEnvName ? 'success' : 'neutral'
            }
          ]}
        />

        {runtime.startedAt !== undefined && (
          <Text muted size="xs">
            启动于 <RelativeTime at={runtime.startedAt} format="short" />
          </Text>
        )}

        <Row gap="xs" wrap>
          {isRunning ? (
            <Button
              size="xs"
              variant="outline"
              tone="danger"
              icon="stop"
              disabled={busy}
              onPress={() => handleInstanceAction('stop', config.id)}
            >
              停止
            </Button>
          ) : (
            <Button
              size="xs"
              variant="solid"
              tone="success"
              icon="play"
              disabled={busy}
              onPress={() => handleInstanceAction('start', config.id)}
            >
              启动
            </Button>
          )}
          {isRunning && (
            <Button
              size="xs"
              variant="outline"
              icon="refresh"
              disabled={busy}
              onPress={() => handleInstanceAction('restart', config.id)}
            >
              重启
            </Button>
          )}
          <Button
            size="xs"
            variant="ghost"
            icon="edit"
            disabled={busy}
            onPress={() => openEditForm(config)}
          >
            编辑配置
          </Button>
        </Row>

        <Separator />

        <Stack gap="xs">
          <Heading level={3}>配对与访问</Heading>
          {runtime.browserUrl && (
            <Stack gap="xs">
              <Row justify="between" align="center">
                <Text size="xs" weight="medium">
                  浏览器访问地址
                </Text>
                <Button
                  size="xs"
                  variant="ghost"
                  icon="open-external"
                  onPress={() => handleOpenExternal(runtime.browserUrl!)}
                >
                  打开
                </Button>
              </Row>
              <Code block>{runtime.browserUrl}</Code>
            </Stack>
          )}

          {runtime.mobilePairingUrl && (
            <Stack gap="xs">
              <Text size="xs" weight="medium">
                移动端配对链接
              </Text>
              <Code block>{runtime.mobilePairingUrl}</Code>
            </Stack>
          )}

          {runtime.desktopPairingCode && (
            <Stack gap="xs">
              <Text size="xs" weight="medium">
                桌面端接入码
              </Text>
              <Code block>{runtime.desktopPairingCode}</Code>
            </Stack>
          )}

          {!runtime.browserUrl && !runtime.mobilePairingUrl && !runtime.desktopPairingCode && (
            <Text muted size="xs">
              {isRunning
                ? '点击“刷新配对码”获取最新移动端与桌面端配对链接。'
                : '启动实例后可查看并刷新配对信息。'}
            </Text>
          )}

          <Row gap="xs" wrap>
            <Button
              size="xs"
              variant="outline"
              icon="refresh"
              disabled={busy || !isRunning}
              onPress={() => handleRefreshPairing(config.id, false)}
            >
              刷新配对码
            </Button>
            <Button
              size="xs"
              variant="ghost"
              icon="refresh"
              disabled={busy || !isRunning}
              onPress={() => handleRefreshPairing(config.id, true)}
            >
              轮换配对码
            </Button>
            <Button
              size="xs"
              variant="solid"
              icon="link"
              disabled={busy || !isRunning}
              onPress={() => handleLinkToMain(config.id)}
            >
              {config.linkedEnvName ? '更新主 Orca 接入' : '接入主 Orca'}
            </Button>
          </Row>
        </Stack>

        <Separator />

        <Stack gap="xs">
          <Row justify="between" align="center" gap="xs">
            <Heading level={3}>{`共享项目（${config.sharedProjects.length}）`}</Heading>
            <Button
              size="xs"
              variant="outline"
              icon="folder"
              disabled={busy || !isRunning || config.sharedProjects.length === 0}
              onPress={() => handleSyncProjects(config.id)}
            >
              同步共享项目
            </Button>
          </Row>
          {config.sharedProjects.length === 0 ? (
            <Text muted size="xs">
              未配置共享项目，点击“编辑配置”添加。
            </Text>
          ) : (
            <Stack gap="xs">
              {config.sharedProjects.map((projectPath) => (
                <Code key={projectPath}>{projectPath}</Code>
              ))}
            </Stack>
          )}
        </Stack>

        <Separator />

        <Collapsible
          title={`运行日志（${runtime.logs.length}）`}
          defaultOpen={runtime.status === 'error'}
        >
          {runtime.logs.length === 0 ? (
            <Text muted size="xs">
              暂无日志输出。
            </Text>
          ) : (
            <CodeView code={runtime.logs.join('\n')} label="实例日志" wrap maxHeight="md" />
          )}
        </Collapsible>

        <Separator />

        {isConfirmingDelete ? (
          <Row gap="xs" align="center" wrap>
            <Text tone="danger" size="xs">
              确认删除此实例配置？（保留数据目录）
            </Text>
            <Button
              size="xs"
              variant="solid"
              tone="danger"
              disabled={busy}
              onPress={() => handleDelete(config.id)}
            >
              确认删除
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={busy}
              onPress={() => set(confirmDeleteIdAtom, null)}
            >
              取消
            </Button>
          </Row>
        ) : (
          <Row justify="end">
            <Button
              size="xs"
              variant="ghost"
              tone="danger"
              icon="delete"
              disabled={busy}
              onPress={() => set(confirmDeleteIdAtom, config.id)}
            >
              删除实例
            </Button>
          </Row>
        )}
      </Stack>
    </Card>
  )
}

export default function Panel() {
  const snapshot = read(snapshotAtom)
  const loading = read(loadingAtom)
  const busy = read(busyAtom)
  const errorBanner = read(errorBannerAtom)
  const noticeBanner = read(noticeBannerAtom)
  const formMode = read(formModeAtom)
  const selectedId = read(selectedIdAtom)

  const instances = snapshot?.instances ?? []
  const runningCount = instances.filter((i) => i.runtime.status === 'running').length
  const errorCount = instances.filter((i) => i.runtime.status === 'error').length
  const autoStartCount = instances.filter((i) => i.config.autoStart).length
  const selected =
    instances.find((i) => i.config.id === selectedId) ?? instances[0] ?? null

  const summaryTone: Tone =
    errorCount > 0 ? 'warning' : runningCount > 0 ? 'success' : 'neutral'

  return (
    <Stack gap="md">
      <Stack gap="xs">
        <Row justify="between" align="center">
          <Heading level={2}>Instance Hub</Heading>
          <Badge tone={summaryTone}>{`${runningCount}/${instances.length} 运行中`}</Badge>
        </Row>
        <Row gap="xs" wrap>
          <Button
            size="sm"
            variant="solid"
            icon="add"
            disabled={busy}
            onPress={openCreateForm}
          >
            新建实例
          </Button>
          <Button
            size="sm"
            variant="outline"
            icon="play"
            disabled={busy || autoStartCount === 0}
            onPress={handleStartAllAuto}
          >
            全部启动
          </Button>
          <Button
            size="sm"
            variant="outline"
            icon="stop"
            disabled={busy || runningCount === 0}
            onPress={handleStopAll}
          >
            全部停止
          </Button>
          <IconButton
            size="sm"
            variant="ghost"
            icon="refresh"
            label="刷新状态"
            disabled={busy}
            onPress={() => refreshList()}
          />
        </Row>
      </Stack>

      {errorBanner && (
        <Callout tone="danger" title="操作提示" icon="error">
          <Stack gap="xs">
            <Text size="xs">{errorBanner}</Text>
            <Row justify="end">
              <Button size="xs" variant="ghost" onPress={() => set(errorBannerAtom, null)}>
                关闭
              </Button>
            </Row>
          </Stack>
        </Callout>
      )}

      {noticeBanner && !errorBanner && (
        <Callout tone="success" title="已完成" icon="check">
          <Row justify="between" align="center" gap="xs">
            <Text size="xs">{noticeBanner}</Text>
            <IconButton
              size="xs"
              variant="ghost"
              icon="close"
              label="关闭提示"
              onPress={() => set(noticeBannerAtom, null)}
            />
          </Row>
        </Callout>
      )}

      {renderForm(snapshot, busy)}

      {loading && snapshot === null ? (
        <Skeleton lines={3} label="加载子实例列表" />
      ) : instances.length === 0 && !formMode ? (
        <EmptyState
          icon="layers"
          title="暂无托管子实例"
          description="创建软隔离的无头 Orca 子实例，端口与数据目录独立，生命周期自动跟随主 Orca。"
        >
          <Button size="sm" icon="add" onPress={openCreateForm}>
            新建实例
          </Button>
        </EmptyState>
      ) : (
        <Stack gap="sm">
          {instances.map((item) =>
            renderInstanceRow(item, selected?.config.id === item.config.id, busy)
          )}
        </Stack>
      )}

      {selected && !formMode && renderSelectedDetail(selected, busy)}
    </Stack>
  )
}
