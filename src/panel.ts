// Instance Hub right-sidebar HTML panel (zero external deps, uses --orca-* theme tokens).
import { formatRelativeTime, getStrings, resolveLocale, type UiStrings } from './i18n.ts'
import {
  DEFAULT_BIND_ADDRESS,
  DEFAULT_DATA_ROOT_DISPLAY,
  slugifyInstanceName,
  validatePortCandidate,
  type InstanceConfig,
  type InstancesSnapshot,
  type InstanceStatus,
  type InstanceView
} from './protocol.ts'

interface FormState {
  mode: 'create' | 'edit'
  editingId: string | null
  name: string
  port: string
  bind: string
  pairingAddress: string
  dataDir: string
  dataDirTouched: boolean
  autoStart: boolean
  mobileRelay: boolean
  sharedProjects: string[]
  manualProject: string
  error: string | null
}

interface PanelState {
  snapshot: InstancesSnapshot | null
  loading: boolean
  busy: boolean
  selectedId: string | null
  errorBanner: string | null
  noticeBanner: string | null
  confirmDeleteId: string | null
  logsOpen: boolean
  form: FormState | null
}

const SELECTED_STORAGE_KEY = 'instance-hub.selectedId'

function loadPersistedSelectedId(): string | null {
  try {
    return localStorage.getItem(SELECTED_STORAGE_KEY)
  } catch {
    return null
  }
}

function savePersistedSelectedId(id: string | null): void {
  try {
    if (id) localStorage.setItem(SELECTED_STORAGE_KEY, id)
    else localStorage.removeItem(SELECTED_STORAGE_KEY)
  } catch {
    // ignore storage errors in restricted frames
  }
}

const strings: UiStrings = getStrings(resolveLocale(orca.locale))

const state: PanelState = {
  snapshot: null,
  loading: true,
  busy: false,
  selectedId: loadPersistedSelectedId(),
  errorBanner: null,
  noticeBanner: null,
  confirmDeleteId: null,
  logsOpen: false,
  form: null
}

function formatError(err: unknown): string {
  if (err instanceof Error && err.message) return err.message
  return String(err)
}

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const commaIdx = dataUrl.indexOf(',')
  const b64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl
  const binary = atob(b64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

function statusBadgeClass(status: InstanceStatus): string {
  switch (status) {
    case 'running':
      return 'badge badge-success'
    case 'starting':
    case 'stopping':
      return 'badge badge-accent'
    case 'error':
      return 'badge badge-danger'
    default:
      return 'badge'
  }
}

const ICON_PATHS: Record<string, string> = {
  plus: 'M12 5v14M5 12h14',
  play: 'M6 4l14 8-14 8V4z',
  stop: 'M6 6h12v12H6z',
  refresh: 'M21 12a9 9 0 1 1-2.64-6.36L21 8M21 3v5h-5',
  edit: 'M12 20h9M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z',
  link: 'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71',
  unlink: 'M18.84 12.25l1.72-1.71a5 5 0 0 0-7.07-7.07l-1.72 1.71M5.16 11.75l-1.72 1.71a5 5 0 0 0 7.07 7.07l1.72-1.71M8 2v3M2 8h3M16 19v3M19 16h3',
  download: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3',
  copy: 'M9 9h11v11H9zM5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1',
  external: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14L21 3',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z',
  trash: 'M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6',
  close: 'M18 6L6 18M6 6l12 12',
  layers: 'M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5'
}

function makeIcon(
  name: keyof typeof ICON_PATHS,
  size = 14,
  className?: string
): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('class', className ? `icon ${className}` : 'icon')
  const path = document.createElementNS(ns, 'path')
  path.setAttribute('d', ICON_PATHS[name] ?? ICON_PATHS.layers)
  svg.appendChild(path)
  return svg
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function makeButton(options: {
  label?: string
  title?: string
  icon?: keyof typeof ICON_PATHS
  variant?: string
  disabled?: boolean
  onClick: (ev: MouseEvent) => void
}): HTMLButtonElement {
  const btn = el('button', options.variant ?? 'btn')
  btn.type = 'button'
  if (options.title) btn.title = options.title
  if (options.disabled) btn.disabled = true
  if (options.icon) btn.appendChild(makeIcon(options.icon, 13))
  if (options.label) btn.appendChild(document.createTextNode(options.label))
  btn.addEventListener('click', options.onClick)
  return btn
}

function applySnapshot(next: InstancesSnapshot): void {
  state.snapshot = next
  state.loading = false
  if (!state.selectedId || !next.instances.some((i) => i.config.id === state.selectedId)) {
    state.selectedId = next.instances[0]?.config.id ?? null
    savePersistedSelectedId(state.selectedId)
  }
  render()
}

async function refreshList(): Promise<void> {
  try {
    const next = await orca.plugin.request('instances.list')
    applySnapshot(next)
  } catch (err) {
    state.loading = false
    state.errorBanner = strings.errLoadList(formatError(err))
    render()
  }
}

async function runWithBusy(task: () => Promise<void>): Promise<void> {
  state.busy = true
  state.errorBanner = null
  render()
  try {
    await task()
  } catch (err) {
    state.errorBanner = formatError(err)
  } finally {
    state.busy = false
    render()
  }
}

function openCreateForm(): void {
  const nextPort = state.snapshot?.nextPort ?? 6801
  const dataRoot = state.snapshot?.defaultDataRoot ?? DEFAULT_DATA_ROOT_DISPLAY
  state.form = {
    mode: 'create',
    editingId: null,
    name: '',
    port: String(nextPort),
    bind: DEFAULT_BIND_ADDRESS,
    pairingAddress: '',
    dataDir: `${dataRoot}/instance`,
    dataDirTouched: false,
    autoStart: true,
    mobileRelay: false,
    sharedProjects: [],
    manualProject: '',
    error: null
  }
  state.errorBanner = null
  render()
}

function openEditForm(config: InstanceConfig): void {
  state.form = {
    mode: 'edit',
    editingId: config.id,
    name: config.name,
    port: String(config.port),
    bind: config.bind,
    pairingAddress: config.pairingAddress ?? '',
    dataDir: config.dataDir,
    dataDirTouched: true,
    autoStart: config.autoStart,
    mobileRelay: Boolean(config.mobileRelay),
    sharedProjects: [...config.sharedProjects],
    manualProject: '',
    error: null
  }
  state.errorBanner = null
  render()
}

async function submitForm(): Promise<void> {
  const form = state.form
  if (!form) return

  const name = form.name.trim()
  if (!name) {
    form.error = strings.errNameRequired
    render()
    return
  }

  const portNum = Number.parseInt(form.port.trim(), 10)
  const existingConfigs = (state.snapshot?.instances ?? []).map((i) => i.config)
  const portCheck = validatePortCandidate(portNum, existingConfigs, form.editingId ?? undefined)
  if (!portCheck.ok) {
    form.error =
      portCheck.code === 'range'
        ? strings.errPortRange
        : portCheck.code === 'reserved'
          ? strings.errPortReserved
          : strings.errPortConflict(portCheck.conflictName ?? '')
    render()
    return
  }

  const bind = form.bind.trim() || DEFAULT_BIND_ADDRESS
  const dataDir = form.dataDir.trim()
  if (!dataDir) {
    form.error = strings.errDataDirRequired
    render()
    return
  }

  const pairingAddress = form.pairingAddress.trim()
  form.error = null

  await runWithBusy(async () => {
    if (form.mode === 'create') {
      const res = await orca.plugin.request('instances.create', {
        name,
        port: portNum,
        bind,
        dataDir,
        autoStart: form.autoStart,
        mobileRelay: form.mobileRelay,
        sharedProjects: form.sharedProjects,
        ...(pairingAddress ? { pairingAddress } : {})
      })
      state.selectedId = res.instance.config.id
      savePersistedSelectedId(state.selectedId)
      state.noticeBanner = strings.noticeCreated(res.instance.config.name)
      state.form = null
      applySnapshot(res.snapshot)
    } else if (form.editingId) {
      const res = await orca.plugin.request('instances.update', {
        id: form.editingId,
        name,
        port: portNum,
        bind,
        dataDir,
        pairingAddress,
        autoStart: form.autoStart,
        mobileRelay: form.mobileRelay,
        sharedProjects: form.sharedProjects
      })
      state.noticeBanner = res.instance.runtime.pendingRestart
        ? strings.noticeUpdatedRestartHint(res.instance.config.name)
        : strings.noticeUpdated(res.instance.config.name)
      state.form = null
      applySnapshot(res.snapshot)
    }
  })
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    state.noticeBanner = strings.noticeCopied
    render()
  } catch {
    const area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    document.execCommand('copy')
    area.remove()
    state.noticeBanner = strings.noticeCopied
    render()
  }
}

async function handleSaveQr(item: InstanceView): Promise<void> {
  const dataUrl = item.runtime.mobileQrDataUrl
  if (!dataUrl || !orca.files) return
  try {
    const bytes = dataUrlToBytes(dataUrl)
    const res = await orca.files.saveAs({
      suggestedName: `${item.config.slug}-mobile-qr.png`,
      mimeType: 'image/png',
      data: bytes
    })
    if (res.status === 'saved') {
      state.noticeBanner = strings.noticeQrSaved
      render()
    }
  } catch (err) {
    state.errorBanner = strings.errSaveQr(formatError(err))
    render()
  }
}

async function handleOpenExternal(url: string): Promise<void> {
  if (!orca.shell) return
  try {
    await orca.shell.openExternal(url)
  } catch (err) {
    state.errorBanner = strings.errOpenExternal(formatError(err))
    render()
  }
}

async function handleInstanceAction(action: 'start' | 'stop' | 'restart', id: string): Promise<void> {
  await runWithBusy(async () => {
    const method =
      action === 'start'
        ? 'instances.start'
        : action === 'stop'
          ? 'instances.stop'
          : 'instances.restart'
    const res = await orca.plugin.request(method, { id })
    state.selectedId = id
    savePersistedSelectedId(id)
    if (res.instance.runtime.status === 'error') {
      state.errorBanner = res.instance.runtime.lastError ?? strings.errStartFailed
    } else {
      state.noticeBanner =
        action === 'start'
          ? strings.noticeStarted(res.instance.config.name)
          : action === 'stop'
            ? strings.noticeStopped(res.instance.config.name)
            : strings.noticeRestarted(res.instance.config.name)
    }
    applySnapshot(res.snapshot)
  })
}

function renderForm(): HTMLElement {
  const form = state.form!
  const card = el('div', 'card stack')
  card.appendChild(
    el('h3', 'section-title', form.mode === 'create' ? strings.formCreateTitle : strings.formEditTitle)
  )

  // Name
  const nameField = el('div', 'field')
  nameField.appendChild(el('label', undefined, strings.labelName))
  const nameInput = el('input')
  nameInput.type = 'text'
  nameInput.placeholder = strings.placeholderName
  nameInput.value = form.name
  nameInput.addEventListener('input', () => {
    form.name = nameInput.value
    if (form.mode === 'create' && !form.dataDirTouched) {
      const root = state.snapshot?.defaultDataRoot ?? DEFAULT_DATA_ROOT_DISPLAY
      form.dataDir = `${root}/${slugifyInstanceName(form.name)}`
      dataDirInput.value = form.dataDir
    }
  })
  nameField.appendChild(nameInput)
  card.appendChild(nameField)

  // Port + Bind
  const netRow = el('div', 'field-row-2')
  const portField = el('div', 'field')
  portField.appendChild(el('label', undefined, strings.labelPort))
  const portInput = el('input')
  portInput.type = 'number'
  portInput.min = '1024'
  portInput.max = '65535'
  portInput.value = form.port
  portInput.addEventListener('input', () => {
    form.port = portInput.value
  })
  portField.appendChild(portInput)

  const bindField = el('div', 'field')
  bindField.appendChild(el('label', undefined, strings.labelBind))
  const bindInput = el('input')
  bindInput.type = 'text'
  bindInput.placeholder = DEFAULT_BIND_ADDRESS
  bindInput.value = form.bind
  bindInput.addEventListener('input', () => {
    form.bind = bindInput.value
  })
  bindField.appendChild(bindInput)

  netRow.append(portField, bindField)
  card.appendChild(netRow)

  // Pairing Address
  const pairField = el('div', 'field')
  pairField.appendChild(el('label', undefined, strings.labelPairingAddress))
  const pairInput = el('input')
  pairInput.type = 'text'
  pairInput.placeholder = strings.placeholderPairingAddress
  pairInput.value = form.pairingAddress
  pairInput.addEventListener('input', () => {
    form.pairingAddress = pairInput.value
  })
  pairField.appendChild(pairInput)
  card.appendChild(pairField)

  // Data Dir
  const dataDirField = el('div', 'field')
  dataDirField.appendChild(el('label', undefined, strings.labelDataDir))
  const dataDirInput = el('input')
  dataDirInput.type = 'text'
  dataDirInput.value = form.dataDir
  dataDirInput.addEventListener('input', () => {
    form.dataDirTouched = true
    form.dataDir = dataDirInput.value
  })
  dataDirField.appendChild(dataDirInput)
  card.appendChild(dataDirField)

  // Toggles
  const autoRow = el('label', 'toggle-row')
  autoRow.appendChild(el('span', undefined, strings.labelAutoStart))
  const autoCheck = el('input')
  autoCheck.type = 'checkbox'
  autoCheck.checked = form.autoStart
  autoCheck.addEventListener('change', () => {
    form.autoStart = autoCheck.checked
  })
  autoRow.appendChild(autoCheck)
  card.appendChild(autoRow)

  const relayRow = el('label', 'toggle-row')
  const relayText = el('div', 'stack-sm')
  relayText.appendChild(el('span', undefined, strings.labelMobileRelay))
  relayText.appendChild(el('span', 'small muted', strings.hintMobileRelay))
  const relayCheck = el('input')
  relayCheck.type = 'checkbox'
  relayCheck.checked = form.mobileRelay
  relayCheck.addEventListener('change', () => {
    form.mobileRelay = relayCheck.checked
  })
  relayRow.append(relayText, relayCheck)
  card.appendChild(relayRow)

  card.appendChild(el('div', 'divider'))

  // Shared projects picker
  const projBox = el('div', 'stack-sm')
  projBox.appendChild(el('div', 'section-title', strings.labelSharedProjects))
  const mainProjects = state.snapshot?.mainProjects ?? []
  const knownPaths = new Set(mainProjects.map((p) => p.path))

  if (mainProjects.length > 0) {
    for (const proj of mainProjects) {
      const lbl = el('label', 'project-check')
      const cb = el('input')
      cb.type = 'checkbox'
      cb.checked = form.sharedProjects.includes(proj.path)
      cb.addEventListener('change', () => {
        if (cb.checked) {
          if (!form.sharedProjects.includes(proj.path)) form.sharedProjects.push(proj.path)
        } else {
          form.sharedProjects = form.sharedProjects.filter((p) => p !== proj.path)
        }
      })
      const meta = el('div', 'stack-sm')
      meta.style.minWidth = '0'
      meta.appendChild(el('span', 'truncate', proj.name))
      meta.appendChild(el('span', 'small muted mono truncate', proj.path))
      lbl.append(cb, meta)
      projBox.appendChild(lbl)
    }
  } else {
    projBox.appendChild(el('div', 'small muted', strings.noMainProjects))
  }

  // Manual path input
  const addRow = el('div', 'row')
  const manualInput = el('input')
  manualInput.type = 'text'
  manualInput.placeholder = strings.placeholderManualProject
  manualInput.value = form.manualProject
  manualInput.style.flex = '1'
  manualInput.style.padding = '5px 8px'
  manualInput.style.borderRadius = '6px'
  manualInput.style.border = '1px solid var(--ih-input)'
  manualInput.style.background = 'var(--ih-bg)'
  manualInput.style.color = 'var(--ih-fg)'
  const addManual = () => {
    const val = manualInput.value.trim()
    if (!val) return
    if (!form.sharedProjects.includes(val)) form.sharedProjects.push(val)
    form.manualProject = ''
    render()
  }
  manualInput.addEventListener('input', () => {
    form.manualProject = manualInput.value
  })
  manualInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      addManual()
    }
  })
  addRow.append(
    manualInput,
    makeButton({ label: strings.btnAddPath, variant: 'btn btn-outline', onClick: addManual })
  )
  projBox.appendChild(addRow)

  const customPaths = form.sharedProjects.filter((p) => !knownPaths.has(p))
  for (const p of customPaths) {
    const chip = el('div', 'chip')
    chip.appendChild(el('span', 'truncate', p))
    chip.appendChild(
      makeButton({
        icon: 'close',
        title: p,
        variant: 'btn btn-ghost icon-btn',
        onClick: () => {
          form.sharedProjects = form.sharedProjects.filter((x) => x !== p)
          render()
        }
      })
    )
    projBox.appendChild(chip)
  }

  card.appendChild(projBox)

  if (form.error) {
    card.appendChild(el('div', 'callout callout-danger', form.error))
  }

  const actions = el('div', 'row')
  actions.style.justifyContent = 'flex-end'
  actions.append(
    makeButton({
      label: strings.btnCancel,
      variant: 'btn btn-ghost',
      disabled: state.busy,
      onClick: () => {
        state.form = null
        render()
      }
    }),
    makeButton({
      label: form.mode === 'create' ? strings.btnCreate : strings.btnSave,
      variant: 'btn btn-primary',
      disabled: state.busy,
      onClick: () => void submitForm()
    })
  )
  card.appendChild(actions)

  return card
}

function renderInstanceRow(item: InstanceView, selected: boolean): HTMLElement {
  const { config, runtime } = item
  const isRunning = runtime.status === 'running'
  const isActive = isRunning || runtime.status === 'starting'

  const rowCard = el('div', `instance-item stack-sm${selected ? ' selected' : ''}`)
  rowCard.addEventListener('click', () => {
    state.selectedId = config.id
    savePersistedSelectedId(config.id)
    state.confirmDeleteId = null
    render()
  })

  const top = el('div', 'row-between')
  const titleWrap = el('div', 'row')
  titleWrap.style.minWidth = '0'
  titleWrap.appendChild(el('span', `dot dot-${runtime.status}`))
  titleWrap.appendChild(el('span', 'instance-name truncate', config.name))
  top.appendChild(titleWrap)
  top.appendChild(el('span', statusBadgeClass(runtime.status), strings.status[runtime.status]))
  rowCard.appendChild(top)

  const bottom = el('div', 'row-between')
  const meta = el('div', 'row-wrap')
  meta.appendChild(el('span', 'small muted mono', `:${config.port} · ${config.bind}`))
  if (config.autoStart) meta.appendChild(el('span', 'badge', strings.badgeAuto))
  if (config.mobileRelay) meta.appendChild(el('span', 'badge badge-accent', strings.badgeRelay))
  if (config.linkedEnvName) meta.appendChild(el('span', 'badge badge-success', strings.badgeLinked))
  if (runtime.pendingRestart) {
    meta.appendChild(el('span', 'badge badge-warning', strings.badgeRestartNeeded))
  }
  bottom.appendChild(meta)

  const quick = el('div', 'row')
  if (!isActive) {
    quick.appendChild(
      makeButton({
        icon: 'play',
        title: strings.btnStart,
        variant: 'btn btn-success icon-btn',
        disabled: state.busy,
        onClick: (e) => {
          e.stopPropagation()
          void handleInstanceAction('start', config.id)
        }
      })
    )
  } else {
    quick.appendChild(
      makeButton({
        icon: 'stop',
        title: strings.btnStop,
        variant: 'btn btn-danger icon-btn',
        disabled: state.busy,
        onClick: (e) => {
          e.stopPropagation()
          void handleInstanceAction('stop', config.id)
        }
      })
    )
  }
  if (isRunning) {
    quick.appendChild(
      makeButton({
        icon: 'refresh',
        title: strings.btnRestart,
        variant: 'btn btn-ghost icon-btn',
        disabled: state.busy,
        onClick: (e) => {
          e.stopPropagation()
          void handleInstanceAction('restart', config.id)
        }
      })
    )
  }
  bottom.appendChild(quick)
  rowCard.appendChild(bottom)

  if (runtime.status === 'error' && runtime.lastError) {
    rowCard.appendChild(el('div', 'small truncate', runtime.lastError))
  }

  return rowCard
}

function renderSelectedDetail(item: InstanceView): HTMLElement {
  const { config, runtime } = item
  const isRunning = runtime.status === 'running'
  const card = el('div', 'card stack')

  // Header
  const head = el('div', 'stack-sm')
  const headTop = el('div', 'row-between')
  headTop.appendChild(el('h3', 'section-title truncate', config.name))
  headTop.appendChild(el('span', statusBadgeClass(runtime.status), strings.status[runtime.status]))
  head.appendChild(headTop)
  head.appendChild(el('div', 'small muted mono truncate', config.dataDir))
  card.appendChild(head)

  if (runtime.pendingRestart && isRunning) {
    const banner = el('div', 'callout callout-warning row-between')
    banner.appendChild(el('span', undefined, strings.restartPendingBanner))
    banner.appendChild(
      makeButton({
        label: strings.btnRestartNow,
        variant: 'btn btn-primary btn-xs',
        disabled: state.busy,
        onClick: () => void handleInstanceAction('restart', config.id)
      })
    )
    card.appendChild(banner)
  }

  if (runtime.status === 'error') {
    const errBox = el('div', 'callout callout-danger stack-sm')
    errBox.appendChild(el('strong', undefined, strings.errorTitle))
    errBox.appendChild(el('div', undefined, runtime.lastError ?? strings.errorDefault))
    card.appendChild(errBox)
  }

  // Metadata KV grid
  const kv = el('div', 'kv-grid')
  const addKv = (label: string, val: string, mono = false) => {
    const cell = el('div', 'kv-item')
    cell.appendChild(el('span', 'kv-label', label))
    cell.appendChild(el('span', mono ? 'kv-val mono' : 'kv-val', val))
    kv.appendChild(cell)
  }
  addKv(strings.kvListen, `${config.bind}:${config.port}`, true)
  addKv(strings.kvPid, runtime.pid ? String(runtime.pid) : '-', true)
  addKv(strings.kvAutoStart, config.autoStart ? strings.valOn : strings.valOff)
  addKv(strings.kvRelay, config.mobileRelay ? strings.valOn : strings.valOff)
  addKv(strings.kvMainLink, config.linkedEnvName ?? strings.valNotLinked)
  if (runtime.startedAt) {
    addKv(strings.kvStatus, strings.startedAgo(formatRelativeTime(runtime.startedAt, strings)))
  } else {
    addKv(strings.kvStatus, strings.status[runtime.status])
  }
  card.appendChild(kv)

  // Lifecycle controls
  const ctrlRow = el('div', 'row-wrap')
  if (isRunning) {
    ctrlRow.appendChild(
      makeButton({
        label: strings.btnStop,
        icon: 'stop',
        variant: 'btn btn-danger btn-xs',
        disabled: state.busy,
        onClick: () => void handleInstanceAction('stop', config.id)
      })
    )
    ctrlRow.appendChild(
      makeButton({
        label: strings.btnRestart,
        icon: 'refresh',
        variant: 'btn btn-outline btn-xs',
        disabled: state.busy,
        onClick: () => void handleInstanceAction('restart', config.id)
      })
    )
  } else {
    ctrlRow.appendChild(
      makeButton({
        label: strings.btnStart,
        icon: 'play',
        variant: 'btn btn-success btn-xs',
        disabled: state.busy,
        onClick: () => void handleInstanceAction('start', config.id)
      })
    )
  }
  ctrlRow.appendChild(
    makeButton({
      label: strings.btnEdit,
      icon: 'edit',
      variant: 'btn btn-ghost btn-xs',
      disabled: state.busy,
      onClick: () => openEditForm(config)
    })
  )
  card.appendChild(ctrlRow)

  card.appendChild(el('div', 'divider'))

  // Pairing & Mobile QR Section
  const pairingSec = el('div', 'stack')
  const pairingHead = el('div', 'row-between')
  pairingHead.appendChild(el('h4', 'section-title', strings.sectionPairing))
  const pairBtns = el('div', 'row')
  pairBtns.append(
    makeButton({
      label: strings.btnRefreshQr,
      icon: 'refresh',
      variant: 'btn btn-outline btn-xs',
      disabled: state.busy || !isRunning,
      onClick: () =>
        void runWithBusy(async () => {
          const res = await orca.plugin.request('instances.refreshPairing', {
            id: config.id,
            rotate: false
          })
          state.noticeBanner = strings.noticePairingRefreshed
          applySnapshot(res.snapshot)
        })
    }),
    makeButton({
      label: strings.btnRotateQr,
      icon: 'refresh',
      variant: 'btn btn-ghost btn-xs',
      disabled: state.busy || !isRunning,
      onClick: () =>
        void runWithBusy(async () => {
          const res = await orca.plugin.request('instances.refreshPairing', {
            id: config.id,
            rotate: true
          })
          state.noticeBanner = strings.noticePairingRotated
          applySnapshot(res.snapshot)
        })
    })
  )
  pairingHead.appendChild(pairBtns)
  pairingSec.appendChild(pairingHead)

  if (runtime.mobilePairingHint) {
    pairingSec.appendChild(el('div', 'callout callout-warning', runtime.mobilePairingHint))
  }

  const hasQr = Boolean(runtime.mobileQrDataUrl && runtime.mobilePairingUrl)
  const pairingBody = el('div', hasQr ? 'pairing-body has-qr' : 'pairing-body')
  const pairingDetails = el('div', 'pairing-details stack')

  if (hasQr) {
    const qrCard = el('div', 'qr-card')
    const qrTop = el('div', 'row-between')
    qrTop.style.width = '100%'
    qrTop.appendChild(el('strong', 'small', strings.mobileQrTitle))
    const modeLabel =
      runtime.mobileConnectionMode === 'relay' ? strings.modeRelay : strings.modeLan
    qrTop.appendChild(
      el(
        'span',
        runtime.mobileConnectionMode === 'relay' ? 'badge badge-accent' : 'badge',
        modeLabel
      )
    )
    qrCard.appendChild(qrTop)

    const qrFrame = el('div', 'qr-frame')
    const qrImg = el('img', 'qr-img')
    qrImg.src = runtime.mobileQrDataUrl!
    qrImg.alt = `${config.name} mobile pairing QR code`
    qrFrame.appendChild(qrImg)
    qrCard.appendChild(qrFrame)

    qrCard.appendChild(el('div', 'small muted qr-subtitle', strings.mobileQrSubtitle))

    const qrActions = el('div', 'row-wrap')
    if (orca.files) {
      qrActions.appendChild(
        makeButton({
          label: strings.btnSaveQr,
          icon: 'download',
          variant: 'btn btn-outline btn-xs',
          onClick: () => void handleSaveQr(item)
        })
      )
    }
    qrActions.appendChild(
      makeButton({
        label: strings.btnCopyLink,
        icon: 'copy',
        variant: 'btn btn-ghost btn-xs',
        onClick: () => void copyText(runtime.mobilePairingUrl!)
      })
    )
    qrCard.appendChild(qrActions)
    pairingBody.appendChild(qrCard)
  } else if (runtime.mobilePairingUrl) {
    const mobBox = el('div', 'stack-sm')
    const mobRow = el('div', 'row-between')
    mobRow.appendChild(el('span', 'small muted', strings.mobileLinkLabel))
    mobRow.appendChild(
      makeButton({
        label: strings.btnCopyLink,
        icon: 'copy',
        variant: 'btn btn-ghost btn-xs',
        onClick: () => void copyText(runtime.mobilePairingUrl!)
      })
    )
    mobBox.append(mobRow, el('div', 'code-box', runtime.mobilePairingUrl))
    pairingDetails.appendChild(mobBox)
  }

  if (runtime.browserUrl) {
    const webBox = el('div', 'stack-sm')
    const webRow = el('div', 'row-between')
    webRow.appendChild(el('span', 'small muted', strings.browserUrlLabel))
    const webBtns = el('div', 'row')
    if (orca.shell) {
      webBtns.appendChild(
        makeButton({
          label: strings.btnOpenBrowser,
          icon: 'external',
          variant: 'btn btn-outline btn-xs',
          onClick: () => void handleOpenExternal(runtime.browserUrl!)
        })
      )
    }
    webBtns.appendChild(
      makeButton({
        label: strings.btnCopyLink,
        icon: 'copy',
        variant: 'btn btn-ghost btn-xs',
        onClick: () => void copyText(runtime.browserUrl!)
      })
    )
    webRow.appendChild(webBtns)
    webBox.append(webRow, el('div', 'code-box', runtime.browserUrl))
    pairingDetails.appendChild(webBox)
  }

  if (runtime.desktopPairingCode) {
    const deskBox = el('div', 'stack-sm')
    const deskRow = el('div', 'row-between')
    deskRow.appendChild(el('span', 'small muted', strings.desktopCodeLabel))
    deskRow.appendChild(
      makeButton({
        label: strings.btnCopyCode,
        icon: 'copy',
        variant: 'btn btn-ghost btn-xs',
        onClick: () => void copyText(runtime.desktopPairingCode!)
      })
    )
    deskBox.append(deskRow, el('div', 'code-box', runtime.desktopPairingCode))
    pairingDetails.appendChild(deskBox)
  }

  if (!runtime.mobilePairingUrl && !runtime.browserUrl && !runtime.desktopPairingCode) {
    pairingDetails.appendChild(
      el(
        'div',
        'small muted',
        isRunning ? strings.pairingWaitingRunning : strings.pairingStoppedHint
      )
    )
  }

  // Main Orca Link / Unlink buttons
  const linkRow = el('div', 'row-wrap')
  linkRow.appendChild(
    makeButton({
      label: config.linkedEnvName ? strings.btnUpdateLink : strings.btnLinkMain,
      icon: 'link',
      variant: 'btn btn-primary btn-xs',
      disabled: state.busy || !isRunning,
      onClick: () =>
        void runWithBusy(async () => {
          const res = await orca.plugin.request('instances.linkToMain', { id: config.id })
          state.noticeBanner = strings.noticeLinked(res.linkedEnvName)
          applySnapshot(res.snapshot)
        })
    })
  )
  if (config.linkedEnvName) {
    linkRow.appendChild(
      makeButton({
        label: strings.btnUnlinkMain,
        icon: 'unlink',
        variant: 'btn btn-outline btn-xs',
        disabled: state.busy,
        onClick: () =>
          void runWithBusy(async () => {
            const res = await orca.plugin.request('instances.unlinkFromMain', { id: config.id })
            state.noticeBanner = strings.noticeUnlinked(res.unlinkedEnvName)
            applySnapshot(res.snapshot)
          })
      })
    )
  }
  pairingDetails.appendChild(linkRow)
  pairingBody.appendChild(pairingDetails)
  pairingSec.appendChild(pairingBody)
  card.appendChild(pairingSec)

  card.appendChild(el('div', 'divider'))

  // Shared Projects section
  const projSec = el('div', 'stack-sm')
  const projHead = el('div', 'row-between')
  projHead.appendChild(
    el('h4', 'section-title', strings.sectionSharedProjects(config.sharedProjects.length))
  )
  projHead.appendChild(
    makeButton({
      label: strings.btnSyncProjects,
      icon: 'folder',
      variant: 'btn btn-outline btn-xs',
      disabled: state.busy || !isRunning || config.sharedProjects.length === 0,
      onClick: () =>
        void runWithBusy(async () => {
          const res = await orca.plugin.request('instances.syncSharedProjects', { id: config.id })
          const { synced, skipped, failed } = res.result
          if (failed.length > 0) {
            state.errorBanner = strings.noticeSyncedPartial(
              synced.length,
              skipped.length,
              failed.length,
              failed[0]?.error ?? ''
            )
          } else {
            state.noticeBanner = strings.noticeSynced(synced.length, skipped.length)
          }
          applySnapshot(res.snapshot)
        })
    })
  )
  projSec.appendChild(projHead)

  if (runtime.lastProjectSync) {
    const s = runtime.lastProjectSync
    const badgeCls = s.failed > 0 ? 'badge badge-warning' : 'badge badge-success'
    projSec.appendChild(
      el('div', badgeCls, strings.syncStatusText(s.synced, s.skipped, s.failed))
    )
  }

  if (config.sharedProjects.length === 0) {
    projSec.appendChild(el('div', 'small muted', strings.noSharedProjects))
  } else {
    for (const p of config.sharedProjects) {
      projSec.appendChild(el('div', 'chip truncate', p))
    }
  }
  card.appendChild(projSec)

  card.appendChild(el('div', 'divider'))

  // Logs
  const details = el('details')
  details.open = state.logsOpen || runtime.status === 'error'
  details.addEventListener('toggle', () => {
    state.logsOpen = details.open
  })
  details.appendChild(el('summary', undefined, strings.sectionLogs(runtime.logs.length)))
  if (runtime.logs.length === 0) {
    details.appendChild(el('div', 'small muted', strings.noLogs))
  } else {
    details.appendChild(el('pre', 'log-box', runtime.logs.join('\n')))
  }
  card.appendChild(details)

  card.appendChild(el('div', 'divider'))

  // Delete confirmation
  if (state.confirmDeleteId === config.id) {
    const delBox = el('div', 'callout callout-danger stack-sm')
    delBox.appendChild(el('div', undefined, strings.confirmDeletePrompt))
    const delBtns = el('div', 'row')
    delBtns.append(
      makeButton({
        label: strings.btnConfirmDelete,
        variant: 'btn btn-danger-solid btn-xs',
        disabled: state.busy,
        onClick: () =>
          void runWithBusy(async () => {
            const res = await orca.plugin.request('instances.delete', { id: config.id })
            state.confirmDeleteId = null
            if (res.deleted) state.noticeBanner = strings.noticeDeleted
            applySnapshot(res.snapshot)
          })
      }),
      makeButton({
        label: strings.btnCancel,
        variant: 'btn btn-ghost btn-xs',
        disabled: state.busy,
        onClick: () => {
          state.confirmDeleteId = null
          render()
        }
      })
    )
    delBox.appendChild(delBtns)
    card.appendChild(delBox)
  } else {
    const delRow = el('div', 'row')
    delRow.style.justifyContent = 'flex-end'
    delRow.appendChild(
      makeButton({
        label: strings.btnDelete,
        icon: 'trash',
        variant: 'btn btn-ghost btn-xs',
        disabled: state.busy,
        onClick: () => {
          state.confirmDeleteId = config.id
          render()
        }
      })
    )
    card.appendChild(delRow)
  }

  return card
}

function render(): void {
  const root = document.getElementById('app')
  if (!root) return
  root.replaceChildren()

  const instances = state.snapshot?.instances ?? []
  const runningCount = instances.filter((i) => i.runtime.status === 'running').length
  const errorCount = instances.filter((i) => i.runtime.status === 'error').length
  const autoStartCount = instances.filter((i) => i.config.autoStart).length
  const selected = instances.find((i) => i.config.id === state.selectedId) ?? instances[0] ?? null

  // Header
  const header = el('header', 'app-header')
  const titleRow = el('div', 'app-header-title-row')
  titleRow.appendChild(el('h2', 'header-title', strings.appTitle))
  const sumCls =
    errorCount > 0
      ? 'badge badge-warning'
      : runningCount > 0
        ? 'badge badge-success'
        : 'badge'
  titleRow.appendChild(el('span', sumCls, strings.runningSummary(runningCount, instances.length)))
  header.appendChild(titleRow)

  const toolbar = el('div', 'app-toolbar row-wrap')
  toolbar.append(
    makeButton({
      label: strings.btnNew,
      icon: 'plus',
      variant: 'btn btn-primary btn-xs',
      disabled: state.busy,
      onClick: openCreateForm
    }),
    makeButton({
      label: strings.btnStartAuto,
      icon: 'play',
      variant: 'btn btn-outline btn-xs',
      disabled: state.busy || autoStartCount === 0,
      onClick: () =>
        void runWithBusy(async () => {
          const res = await orca.plugin.request('instances.startAllAuto')
          if (res.failed.length > 0) {
            state.errorBanner = strings.noticeStartAllPartial(
              res.startedIds.length,
              res.failed.length,
              res.failed[0]?.error ?? ''
            )
          } else {
            state.noticeBanner = strings.noticeStartAll(res.startedIds.length)
          }
          applySnapshot(res.snapshot)
        })
    }),
    makeButton({
      label: strings.btnRestartAll,
      icon: 'refresh',
      variant: 'btn btn-outline btn-xs',
      disabled: state.busy || runningCount === 0,
      onClick: () =>
        void runWithBusy(async () => {
          const res = await orca.plugin.request('instances.restartAll')
          if (res.failed.length > 0) {
            state.errorBanner = strings.noticeRestartAllPartial(
              res.restartedIds.length,
              res.failed.length,
              res.failed[0]?.error ?? ''
            )
          } else {
            state.noticeBanner = strings.noticeRestartAll(res.restartedIds.length)
          }
          applySnapshot(res.snapshot)
        })
    }),
    makeButton({
      label: strings.btnStopAll,
      icon: 'stop',
      variant: 'btn btn-outline btn-xs',
      disabled: state.busy || runningCount === 0,
      onClick: () =>
        void runWithBusy(async () => {
          const res = await orca.plugin.request('instances.stopAll')
          state.noticeBanner = strings.noticeStopAll(res.stoppedIds.length)
          applySnapshot(res.snapshot)
        })
    }),
    makeButton({
      icon: 'refresh',
      title: strings.btnRefresh,
      variant: 'btn btn-ghost icon-btn',
      disabled: state.busy,
      onClick: () => void refreshList()
    })
  )
  header.appendChild(toolbar)
  root.appendChild(header)

  // Banners
  if (state.errorBanner) {
    const err = el('div', 'callout callout-danger row-between')
    err.appendChild(el('span', undefined, state.errorBanner))
    err.appendChild(
      makeButton({
        icon: 'close',
        title: strings.btnDismiss,
        variant: 'btn btn-ghost icon-btn',
        onClick: () => {
          state.errorBanner = null
          render()
        }
      })
    )
    root.appendChild(err)
  } else if (state.noticeBanner) {
    const notice = el('div', 'callout callout-success row-between')
    notice.appendChild(el('span', undefined, state.noticeBanner))
    notice.appendChild(
      makeButton({
        icon: 'close',
        title: strings.btnDismiss,
        variant: 'btn btn-ghost icon-btn',
        onClick: () => {
          state.noticeBanner = null
          render()
        }
      })
    )
    root.appendChild(notice)
  }

  // Main content area: loading / empty / form-only / master-detail workspace
  if (state.loading && state.snapshot === null) {
    root.appendChild(el('div', 'card loading-state small muted', strings.loadingList))
  } else if (instances.length === 0 && !state.form) {
    const empty = el('div', 'empty-state')
    const iconWrap = el('div', 'empty-icon-wrap')
    iconWrap.appendChild(makeIcon('layers', 36, 'empty-state-icon'))
    empty.appendChild(iconWrap)
    empty.appendChild(el('strong', 'empty-state-title', strings.emptyTitle))
    empty.appendChild(el('div', 'small muted empty-state-desc', strings.emptyDesc))
    empty.appendChild(
      makeButton({
        label: strings.btnNew,
        icon: 'plus',
        variant: 'btn btn-primary',
        onClick: openCreateForm
      })
    )
    root.appendChild(empty)
  } else if (instances.length === 0 && state.form) {
    const formWrap = el('div', 'form-only-wrap')
    formWrap.appendChild(renderForm())
    root.appendChild(formWrap)
  } else {
    const workspace = el('div', 'workspace-grid')
    const listPane = el('div', 'instance-list-pane stack-sm')
    for (const item of instances) {
      listPane.appendChild(renderInstanceRow(item, selected?.config.id === item.config.id))
    }
    workspace.appendChild(listPane)

    if (state.form) {
      const formPane = el('div', 'detail-pane detail-pane-form')
      formPane.appendChild(renderForm())
      workspace.appendChild(formPane)
    } else if (selected) {
      const detailPane = el('div', 'detail-pane')
      detailPane.appendChild(renderSelectedDetail(selected))
      workspace.appendChild(detailPane)
    }

    root.appendChild(workspace)
  }
}

// Subscribe to live worker pushes and theme changes
orca.plugin.on('instances.changed', (next) => {
  applySnapshot(next)
})
orca.on('theme', () => {
  // CSS variables update automatically in place.
})

render()
void refreshList()
