<p align="right"><a href="./README.md">English</a></p>

![Instance Hub](./assets/cover.jpg)

# Instance Hub

**[Orca](https://www.onorca.dev/) 多实例编排插件。** 在主 Orca 应用内统一管理多个软隔离的无头 Orca 子实例（`orca serve`），支持移动端扫码配对二维码、浏览器访问、单向接入/取消接入主 Orca、按需共享项目目录，且所有子实例生命周期自动跟随主 Orca。

- **插件目录页**：https://www.onorca.dev/plugins/yongnianliu/orca-instance-hub
- **GitHub 仓库**：https://github.com/yongnianliu/orca-instance-hub
- **一键安装**：`orca plugin install yongnianliu/orca-instance-hub`

---

## 核心特性

使用 Orca Mobile 远程协作、多套隔离工作环境或实验性任务时，往往需要运行多个独立的 Orca 服务，但手动维护多个终端标签、环境变量和残留后台进程非常繁琐。

**Instance Hub** 让主 Orca 成为所有无头子实例的统一控制面：

- **生命周期跟随主 Orca**：主 Orca 启动时自动并发拉起开启了 `autoStart` 的子实例；启动前自动清理残留 PID；子实例异常退出时发送桌面通知；主 Orca 退出或插件停用时优雅终止（`SIGTERM`，超时自动降级 `SIGKILL`）全部托管子实例。
- **软隔离无头运行**：每个子实例拥有独立 UUID（`ORCA_INSTANCE_ID`）、独立数据目录（`ORCA_USER_DATA_PATH`，默认 `~/.orca/instances/<slug>`）、独立监听端口（默认从 `6801` 自动分配并自动跳过主 Orca 的 `6768`），并默认使用 `ORCA_SERVE_RUNTIME=orcad` 运行（无多余 Electron 窗口，不占用 macOS Dock 图标）。
- **可扫描移动端配对二维码**：实例启动就绪后自动拉取配对信息，使用零依赖纯 TypeScript QR/PNG 编码器实时渲染高对比度白底黑码二维码（自带 4 模块白色静区，深色模式下亦可秒扫）。支持 **保存二维码 PNG**、**复制配对链接**、**刷新 / 轮换凭证**，以及可选的 **Orca Relay 中继模式（`--relay`）** 用于局域网外远程扫码配对。
- **浏览器与桌面端访问**：自动提取并展示 Web 客户端访问地址（一键在默认浏览器打开）及桌面端接入码。
- **单向接入与取消接入主 Orca**：一键将运行中的子实例单向注册到主 Orca（`orca environment add`），或随时取消接入（`orca environment rm`）。
- **按需共享项目目录**：可直接勾选主 Orca 本地项目（`workspace:read`）或手动添加绝对路径，以幂等方式同步至子实例（`orca repo add`，自动识别 `git` / `folder`），并显示实时同步结果。
- **完整管理体验与中英双语界面**：支持创建/编辑实例、端口冲突校验、运行中修改配置后的“需重启生效”提示、批量操作（启动自启 / 全部重启 / 全部停止）、底部状态栏实时计数（`Instances X/Y`）、命令面板快捷指令，并根据 `orca.locale` 自动切换中文/英文界面。

---

## 界面预览

### 深色主题（Dark）

![Instance Hub 深色主题](./assets/screenshot-dark.png)

### 浅色主题（Light）

![Instance Hub 浅色主题](./assets/screenshot-light.png)

---

## 安装与授权说明

由于 `instance-hub` 需要在本机拉起并托管 `orca serve` 子进程，插件使用 `trusted-worker` 执行级别，并仅申请三个最小权限（`storage:own`、`notifications:show`、`workspace:read`）。Orca 会在启用前要求你明确审查并批准权限指纹。

### 从 GitHub 安装（推荐）

```sh
# 1. 安装并查看权限声明与批准指纹
orca plugin install yongnianliu/orca-instance-hub

# 2. 确认权限后，使用输出中的指纹完成批准
orca plugin install yongnianliu/orca-instance-hub --approve <fingerprint>

# 3. 打开右侧边栏 Instance Hub 面板
orca plugin open yongnianliu.instance-hub --panel instance-hub
```

也可以在 Orca 插件目录页面查看：
https://www.onorca.dev/plugins/yongnianliu/orca-instance-hub

### 从本地目录安装

```sh
git clone https://github.com/yongnianliu/orca-instance-hub.git
cd orca-instance-hub
orca plugin install .
# 按提示使用 --approve <fingerprint> 确认启用
```

---

## 项目架构

| 文件 | 职责说明 |
| --- | --- |
| `orca-plugin.json` | Format 2 插件清单（`trusted-worker`、`engines.orca >= 1.4.300`、HTML 侧边栏面板、状态栏项、命令、最小权限与视觉资源）。 |
| `src/protocol.ts` | 面板与 Worker 共享的 TypeScript 类型、RPC/事件契约及端口/名称纯函数校验。 |
| `src/qr.ts` | 零依赖 ISO/IEC 18004 二维码编码器（支持 Version 1–25、Byte 模式、Reed-Solomon L/M 纠错）与基于 `node:zlib` 的轻量 PNG 编码器。 |
| `src/pairing.ts` | Orca CLI 路径探测、子实例/主实例环境隔离构造器、Orca `1.4.326+` JSON/文本解析、`--relay` 回退提示、主 Orca 接入/取消接入及项目同步。 |
| `src/process-manager.ts` | 可注入 `ProcessRunner` 与 `InstanceProcessManager`，负责子进程生命周期、启动后自动获取配对二维码、ANSI 日志脱敏与环形缓存（150 行）、PID 持久化及优雅退出。 |
| `src/worker.ts` | `trusted-worker` 入口（`activate` / `deactivate`）、配置存储、残留 PID 清理、非阻塞自动启动、RPC 处理器、命令注册、通知与状态栏更新。 |
| `src/i18n.ts` | 中英双语 UI 文案与相对时间格式化。 |
| `src/panel.html`, `src/panel.css`, `src/panel.ts` | 零外部依赖的沙盒 HTML 面板，完整适配 Orca `--orca-*` 主题变量，内置二维码展示、`files.saveAs` 导出 PNG 与 `shell.openExternal` 跳转。 |
| `src/qr.test.ts`, `src/worker.test.ts` | 单元测试，覆盖 QR 编码、PNG 生成、语言/端口校验、启动自动获取配对、`--relay` 提示回退、接入/取消接入、编辑校验与进程生命周期。 |

---

## 软隔离安全边界说明

Instance Hub 管理的子实例提供的是 **Profile 级软隔离**，**并非** 操作系统级虚拟机或容器沙箱：

- 每个子实例拥有独立的配置与数据目录（`ORCA_USER_DATA_PATH`）、独立服务身份（`ORCA_INSTANCE_ID`）、独立配对凭证、项目列表与监听端口。
- 所有子实例依然运行在当前操作系统用户权限下。任何被允许在子实例中打开终端的配对客户端或 Agent，均会继承该系统用户的文件系统与进程权限。
- `instance-hub` 仅申请 `storage:own`、`notifications:show`、`workspace:read` 三项能力，且面板 UI 零外部网络请求。
- 仅本机使用时建议监听 `127.0.0.1`；远程配对请优先使用内网 / Tailscale 地址（`pairingAddress`）或已登录的 Orca Relay（`--relay`），避免直接暴露到不可信公网。

---

## 开发与校验

要求 Orca `>= 1.4.300` 且已安装 `orca` CLI，零 `npm install`、零构建步骤即可开发与测试：

```sh
orca plugin validate . --json
orca plugin test . --json
orca plugin check . --json
orca plugin inspect . --json
orca plugin release-entry . --json
```

本地实时调试：

```sh
orca plugin dev watch .
```

## 开源协议

[MIT](./LICENSE) © 2026 [yongnianliu](https://github.com/yongnianliu)
