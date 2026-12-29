// Locale-aware bilingual strings (English default, Chinese when env.locale starts with 'zh').
import type { InstanceStatus } from './protocol.ts'

export type SupportedLocale = 'en' | 'zh'

export function resolveLocale(rawLocale?: string | null): SupportedLocale {
  if (typeof rawLocale === 'string' && rawLocale.trim().toLowerCase().startsWith('zh')) {
    return 'zh'
  }
  return 'en'
}

export interface UiStrings {
  appTitle: string
  runningSummary: (running: number, total: number) => string
  btnNew: string
  btnStartAuto: string
  btnRestartAll: string
  btnStopAll: string
  btnRefresh: string
  btnDismiss: string
  loadingList: string
  emptyTitle: string
  emptyDesc: string
  // Statuses
  status: Record<InstanceStatus, string>
  badgeAuto: string
  badgeRelay: string
  badgeLinked: string
  badgeRestartNeeded: string
  // Form
  formCreateTitle: string
  formEditTitle: string
  labelName: string
  placeholderName: string
  labelPort: string
  labelBind: string
  labelPairingAddress: string
  placeholderPairingAddress: string
  labelDataDir: string
  labelAutoStart: string
  labelMobileRelay: string
  hintMobileRelay: string
  labelSharedProjects: string
  noMainProjects: string
  labelManualProject: string
  placeholderManualProject: string
  btnAddPath: string
  btnCancel: string
  btnCreate: string
  btnSave: string
  // Validation
  errNameRequired: string
  errPortRange: string
  errPortReserved: string
  errPortConflict: (name: string) => string
  errDataDirRequired: string
  // Detail card
  restartPendingBanner: string
  btnRestartNow: string
  errorTitle: string
  errorDefault: string
  kvStatus: string
  kvListen: string
  kvPid: string
  kvAutoStart: string
  kvRelay: string
  kvMainLink: string
  valOn: string
  valOff: string
  valNotLinked: string
  startedAgo: (label: string) => string
  btnStart: string
  btnStop: string
  btnRestart: string
  btnEdit: string
  // Pairing & QR
  sectionPairing: string
  mobileQrTitle: string
  mobileQrSubtitle: string
  modeLan: string
  modeRelay: string
  btnSaveQr: string
  btnCopyLink: string
  btnCopyCode: string
  btnRefreshQr: string
  btnRotateQr: string
  mobileLinkLabel: string
  browserUrlLabel: string
  btnOpenBrowser: string
  desktopCodeLabel: string
  btnLinkMain: string
  btnUpdateLink: string
  btnUnlinkMain: string
  pairingWaitingRunning: string
  pairingStoppedHint: string
  // Shared projects
  sectionSharedProjects: (count: number) => string
  btnSyncProjects: string
  noSharedProjects: string
  syncStatusText: (synced: number, skipped: number, failed: number) => string
  // Logs & Delete
  sectionLogs: (count: number) => string
  noLogs: string
  btnDelete: string
  confirmDeletePrompt: string
  btnConfirmDelete: string
  // Notices
  noticeCreated: (name: string) => string
  noticeUpdated: (name: string) => string
  noticeUpdatedRestartHint: (name: string) => string
  noticeStarted: (name: string) => string
  noticeStopped: (name: string) => string
  noticeRestarted: (name: string) => string
  noticeStartAll: (started: number) => string
  noticeStartAllPartial: (started: number, failed: number, firstErr: string) => string
  noticeRestartAll: (restarted: number) => string
  noticeRestartAllPartial: (restarted: number, failed: number, firstErr: string) => string
  noticeStopAll: (stopped: number) => string
  noticePairingRefreshed: string
  noticePairingRotated: string
  noticeLinked: (envName: string) => string
  noticeUnlinked: (envName: string) => string
  noticeSynced: (synced: number, skipped: number) => string
  noticeSyncedPartial: (synced: number, skipped: number, failed: number, firstErr: string) => string
  noticeDeleted: string
  noticeCopied: string
  noticeQrSaved: string
  errLoadList: (err: string) => string
  errOpenExternal: (err: string) => string
  errSaveQr: (err: string) => string
  errStartFailed: string
  justNow: string
  minutesAgo: (m: number) => string
  hoursAgo: (h: number) => string
  daysAgo: (d: number) => string
}

const EN_STRINGS: UiStrings = {
  appTitle: 'Instance Hub',
  runningSummary: (r, t) => `${r}/${t} running`,
  btnNew: 'New Instance',
  btnStartAuto: 'Start Auto',
  btnRestartAll: 'Restart All',
  btnStopAll: 'Stop All',
  btnRefresh: 'Refresh',
  btnDismiss: 'Dismiss',
  loadingList: 'Loading managed instances...',
  emptyTitle: 'No managed sub-instances yet',
  emptyDesc:
    'Create soft-isolated headless Orca sub-instances with dedicated ports, profiles, mobile QR pairing, and lifecycle tied to Orca.',
  status: {
    running: 'Running',
    starting: 'Starting',
    stopping: 'Stopping',
    error: 'Error',
    stopped: 'Stopped'
  },
  badgeAuto: 'Auto',
  badgeRelay: 'Relay',
  badgeLinked: 'Linked',
  badgeRestartNeeded: 'Restart needed',
  formCreateTitle: 'New Sub-Instance',
  formEditTitle: 'Edit Sub-Instance',
  labelName: 'Instance Name',
  placeholderName: 'e.g. Mobile Lab',
  labelPort: 'Port',
  labelBind: 'Bind Address',
  labelPairingAddress: 'Pairing Address (optional)',
  placeholderPairingAddress: 'Tailscale or LAN IP (auto-detected if blank)',
  labelDataDir: 'Data Directory',
  labelAutoStart: 'Auto-start with main Orca',
  labelMobileRelay: 'Mobile Relay (--relay)',
  hintMobileRelay: 'Pair outside LAN via Orca Relay (requires `orca auth login` on this host).',
  labelSharedProjects: 'Shared Projects',
  noMainProjects: 'No local projects detected in main Orca. Add absolute paths manually below.',
  labelManualProject: 'Add custom path',
  placeholderManualProject: '/abs/path/to/project',
  btnAddPath: 'Add',
  btnCancel: 'Cancel',
  btnCreate: 'Create Instance',
  btnSave: 'Save Changes',
  errNameRequired: 'Instance name is required.',
  errPortRange: 'Port must be an integer between 1024 and 65535.',
  errPortReserved: 'Port 6768 is reserved for the main Orca app.',
  errPortConflict: (name) => `Port is already assigned to "${name}".`,
  errDataDirRequired: 'Data directory is required.',
  restartPendingBanner: 'Configuration changed while running. Restart this instance to apply.',
  btnRestartNow: 'Restart Now',
  errorTitle: 'Instance Error',
  errorDefault: 'Sub-instance exited unexpectedly.',
  kvStatus: 'Status',
  kvListen: 'Listen',
  kvPid: 'PID',
  kvAutoStart: 'Auto-start',
  kvRelay: 'Mobile Relay',
  kvMainLink: 'Main Orca Link',
  valOn: 'Enabled',
  valOff: 'Off',
  valNotLinked: 'Not linked',
  startedAgo: (label) => `Started ${label}`,
  btnStart: 'Start',
  btnStop: 'Stop',
  btnRestart: 'Restart',
  btnEdit: 'Edit',
  sectionPairing: 'Pairing & Access',
  mobileQrTitle: 'Orca Mobile QR Code',
  mobileQrSubtitle: 'Scan with Orca Mobile to pair directly with this sub-instance.',
  modeLan: 'LAN / Tailscale',
  modeRelay: 'Orca Relay',
  btnSaveQr: 'Save QR PNG',
  btnCopyLink: 'Copy Link',
  btnCopyCode: 'Copy Code',
  btnRefreshQr: 'Refresh',
  btnRotateQr: 'Rotate',
  mobileLinkLabel: 'Mobile Pairing Link',
  browserUrlLabel: 'Browser URL',
  btnOpenBrowser: 'Open',
  desktopCodeLabel: 'Desktop Pairing Code',
  btnLinkMain: 'Link to Main Orca',
  btnUpdateLink: 'Update Main Link',
  btnUnlinkMain: 'Unlink',
  pairingWaitingRunning: 'Fetching pairing QR and links... Click Refresh if it takes a moment.',
  pairingStoppedHint: 'Start this instance to generate its scannable mobile QR code and pairing links.',
  sectionSharedProjects: (count) => `Shared Projects (${count})`,
  btnSyncProjects: 'Sync Now',
  noSharedProjects: 'No shared projects configured. Click Edit to attach repositories or folders.',
  syncStatusText: (s, sk, f) =>
    f > 0 ? `Synced ${s} · Existing ${sk} · Failed ${f}` : `Synced ${s} · Existing ${sk}`,
  sectionLogs: (count) => `Runtime Logs (${count})`,
  noLogs: 'No log output yet.',
  btnDelete: 'Delete Instance',
  confirmDeletePrompt: 'Delete this instance config? (Its data directory on disk is kept.)',
  btnConfirmDelete: 'Confirm Delete',
  noticeCreated: (name) => `Created instance "${name}".`,
  noticeUpdated: (name) => `Updated "${name}".`,
  noticeUpdatedRestartHint: (name) => `Updated "${name}". Restart it to apply port/bind/dataDir changes.`,
  noticeStarted: (name) => `Started "${name}".`,
  noticeStopped: (name) => `Stopped "${name}".`,
  noticeRestarted: (name) => `Restarted "${name}".`,
  noticeStartAll: (n) => `Started ${n} auto-start instance(s).`,
  noticeStartAllPartial: (s, f, e) => `Started ${s}, failed ${f}${e ? ` (${e})` : ''}.`,
  noticeRestartAll: (n) => `Restarted ${n} running instance(s).`,
  noticeRestartAllPartial: (s, f, e) => `Restarted ${s}, failed ${f}${e ? ` (${e})` : ''}.`,
  noticeStopAll: (n) => `Stopped ${n} managed instance(s).`,
  noticePairingRefreshed: 'Pairing info & QR refreshed.',
  noticePairingRotated: 'Pairing credentials & QR rotated.',
  noticeLinked: (envName) => `Linked one-way to main Orca as "${envName}".`,
  noticeUnlinked: (envName) => `Unlinked "${envName}" from main Orca.`,
  noticeSynced: (s, sk) => `Shared projects synced: ${s} added, ${sk} already present.`,
  noticeSyncedPartial: (s, sk, f, e) => `Sync finished: ${s} added, ${sk} existing, ${f} failed (${e}).`,
  noticeDeleted: 'Deleted instance configuration.',
  noticeCopied: 'Copied to clipboard.',
  noticeQrSaved: 'Saved QR code PNG.',
  errLoadList: (e) => `Failed to load instances: ${e}`,
  errOpenExternal: (e) => `Could not open URL: ${e}`,
  errSaveQr: (e) => `Could not save QR PNG: ${e}`,
  errStartFailed: 'Failed to start instance.',
  justNow: 'just now',
  minutesAgo: (m) => `${m}m ago`,
  hoursAgo: (h) => `${h}h ago`,
  daysAgo: (d) => `${d}d ago`
}

const ZH_STRINGS: UiStrings = {
  appTitle: 'Instance Hub',
  runningSummary: (r, t) => `${r}/${t} 运行中`,
  btnNew: '新建实例',
  btnStartAuto: '启动自启',
  btnRestartAll: '全部重启',
  btnStopAll: '全部停止',
  btnRefresh: '刷新',
  btnDismiss: '关闭',
  loadingList: '正在加载托管子实例...',
  emptyTitle: '暂无托管子实例',
  emptyDesc: '创建软隔离的无头 Orca 子实例，端口与数据目录独立，支持移动端扫码配对，生命周期自动跟随主 Orca。',
  status: {
    running: '运行中',
    starting: '启动中',
    stopping: '停止中',
    error: '异常',
    stopped: '已停止'
  },
  badgeAuto: '自启',
  badgeRelay: 'Relay',
  badgeLinked: '已接入',
  badgeRestartNeeded: '需重启生效',
  formCreateTitle: '新建子实例',
  formEditTitle: '编辑子实例',
  labelName: '实例名称',
  placeholderName: '例如：Mobile Lab',
  labelPort: '端口',
  labelBind: '监听地址',
  labelPairingAddress: '配对地址（可选）',
  placeholderPairingAddress: 'Tailscale 或 LAN IP，留空自动探测',
  labelDataDir: '数据目录',
  labelAutoStart: '随主 Orca 自动启动',
  labelMobileRelay: '移动端中继配对（--relay）',
  hintMobileRelay: '允许在局域网外通过 Orca Relay 扫码配对（需先在宿主机登录 `orca auth login`）。',
  labelSharedProjects: '共享项目目录',
  noMainProjects: '未检测到主 Orca 本地项目，可在下方手动输入绝对路径。',
  labelManualProject: '手动添加路径',
  placeholderManualProject: '/abs/path/to/project',
  btnAddPath: '添加',
  btnCancel: '取消',
  btnCreate: '创建实例',
  btnSave: '保存修改',
  errNameRequired: '请输入实例名称。',
  errPortRange: '端口必须为 1024 到 65535 之间的整数。',
  errPortReserved: '端口 6768 为主 Orca 保留端口，请使用其他端口。',
  errPortConflict: (name) => `该端口已被“${name}”占用。`,
  errDataDirRequired: '请填写数据目录。',
  restartPendingBanner: '运行期间修改了实例配置，重启该实例后生效。',
  btnRestartNow: '立即重启',
  errorTitle: '实例异常',
  errorDefault: '子实例意外退出。',
  kvStatus: '状态',
  kvListen: '监听',
  kvPid: 'PID',
  kvAutoStart: '自动启动',
  kvRelay: '中继配对',
  kvMainLink: '主 Orca 接入',
  valOn: '开启',
  valOff: '关闭',
  valNotLinked: '未接入',
  startedAgo: (label) => `启动于 ${label}`,
  btnStart: '启动',
  btnStop: '停止',
  btnRestart: '重启',
  btnEdit: '编辑配置',
  sectionPairing: '配对与访问',
  mobileQrTitle: 'Orca Mobile 配对二维码',
  mobileQrSubtitle: '使用 Orca 移动端扫码直接连接此子实例。',
  modeLan: '局域网 / Tailscale',
  modeRelay: 'Orca Relay 中继',
  btnSaveQr: '保存二维码 PNG',
  btnCopyLink: '复制链接',
  btnCopyCode: '复制接入码',
  btnRefreshQr: '刷新',
  btnRotateQr: '轮换',
  mobileLinkLabel: '移动端配对链接',
  browserUrlLabel: '浏览器访问地址',
  btnOpenBrowser: '打开',
  desktopCodeLabel: '桌面端接入码',
  btnLinkMain: '接入主 Orca',
  btnUpdateLink: '更新接入',
  btnUnlinkMain: '取消接入',
  pairingWaitingRunning: '正在自动获取配对二维码与链接… 若稍慢可点击“刷新”。',
  pairingStoppedHint: '启动实例后将自动生成可扫描的移动端配对二维码与访问链接。',
  sectionSharedProjects: (count) => `共享项目（${count}）`,
  btnSyncProjects: '立即同步',
  noSharedProjects: '未配置共享项目，点击“编辑配置”添加。',
  syncStatusText: (s, sk, f) =>
    f > 0 ? `新增 ${s} · 已存在 ${sk} · 失败 ${f}` : `新增 ${s} · 已存在 ${sk}`,
  sectionLogs: (count) => `运行日志（${count}）`,
  noLogs: '暂无日志输出。',
  btnDelete: '删除实例',
  confirmDeletePrompt: '确认删除此实例配置？（磁盘上的数据目录将保留）',
  btnConfirmDelete: '确认删除',
  noticeCreated: (name) => `已创建实例“${name}”。`,
  noticeUpdated: (name) => `已更新“${name}”配置。`,
  noticeUpdatedRestartHint: (name) => `已更新“${name}”配置，重启后生效。`,
  noticeStarted: (name) => `已启动“${name}”。`,
  noticeStopped: (name) => `已停止“${name}”。`,
  noticeRestarted: (name) => `已重启“${name}”。`,
  noticeStartAll: (n) => `已启动 ${n} 个自启实例。`,
  noticeStartAllPartial: (s, f, e) => `启动完成：成功 ${s}，失败 ${f}${e ? `（${e}）` : ''}。`,
  noticeRestartAll: (n) => `已重启 ${n} 个运行中实例。`,
  noticeRestartAllPartial: (s, f, e) => `重启完成：成功 ${s}，失败 ${f}${e ? `（${e}）` : ''}。`,
  noticeStopAll: (n) => `已停止 ${n} 个托管实例。`,
  noticePairingRefreshed: '已刷新配对信息与二维码。',
  noticePairingRotated: '已轮换配对凭证与二维码。',
  noticeLinked: (envName) => `已单向接入主 Orca（环境名：${envName}）。`,
  noticeUnlinked: (envName) => `已从主 Orca 取消接入“${envName}”。`,
  noticeSynced: (s, sk) => `共享项目已同步：新增 ${s}，已存在 ${sk}。`,
  noticeSyncedPartial: (s, sk, f, e) => `同步完成：新增 ${s}，已存在 ${sk}，失败 ${f}（${e}）。`,
  noticeDeleted: '已删除子实例配置。',
  noticeCopied: '已复制到剪贴板。',
  noticeQrSaved: '已保存二维码 PNG。',
  errLoadList: (e) => `加载实例列表失败：${e}`,
  errOpenExternal: (e) => `无法打开链接：${e}`,
  errSaveQr: (e) => `保存二维码失败：${e}`,
  errStartFailed: '实例启动失败。',
  justNow: '刚刚',
  minutesAgo: (m) => `${m} 分钟前`,
  hoursAgo: (h) => `${h} 小时前`,
  daysAgo: (d) => `${d} 天前`
}

export function getStrings(locale: SupportedLocale): UiStrings {
  return locale === 'zh' ? ZH_STRINGS : EN_STRINGS
}

export function formatRelativeTime(at: number, strings: UiStrings, now = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((now - at) / 1000))
  if (diffSec < 60) return strings.justNow
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return strings.minutesAgo(diffMin)
  const diffHours = Math.floor(diffMin / 60)
  if (diffHours < 24) return strings.hoursAgo(diffHours)
  return strings.daysAgo(Math.floor(diffHours / 24))
}
