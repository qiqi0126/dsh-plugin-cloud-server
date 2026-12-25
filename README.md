# 云服务器直控 · DSH Cloud Server

<p align="center">
  <img src="https://cdn.jsdelivr.net/gh/qiqi0126/dsh-plugin-cloud-server@main/assets/icon.png" alt="DSH Cloud Server icon" width="180" height="180">
</p>

<p align="center">
  <strong>让 DeepSeek Harness 通过 SSH 直接操控云服务器 —— 执行命令、传输文件、写配置、查主机，危险命令先审批。</strong><br>
  <strong>Let DeepSeek Harness operate cloud servers directly over SSH — run commands, transfer files, write configs and inspect hosts, with a human approval gate before destructive commands.</strong>
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-2563EB.svg"></a>
  <a href="CHANGELOG.md"><img alt="DSH Plugin v0.1.0" src="https://img.shields.io/badge/dsh%20plugin-v0.1.0-7C3AED.svg"></a>
  <a href="docs/ARCHITECTURE.md"><img alt="Platform" src="https://img.shields.io/badge/platform-Windows%20%2F%20Linux%20%2F%20macOS-0078D6.svg"></a>
  <a href="docs/ARCHITECTURE.md"><img alt="Runtime" src="https://img.shields.io/badge/runtime-Node.js%2022%2B-5391FE.svg"></a>
  <a href="docs/ARCHITECTURE.md"><img alt="Transport" src="https://img.shields.io/badge/transport-ssh2%20%2B%20SFTP-512BD4.svg"></a>
  <a href="#文档索引"><img alt="Docs" src="https://img.shields.io/badge/docs-bilingual%20%E4%B8%AD%2FEN-10B981.svg"></a>
</p>

<p align="center">
  <a href="#简体中文">简体中文</a> · <a href="#english">English</a> · <a href="docs/ARCHITECTURE.md">架构说明 Architecture</a> · <a href="docs/FAQ.md">常见问题 FAQ</a>
</p>

---

## 简体中文

### 项目简介

**云服务器直控（dsh-plugin-cloud-server）** 是一个 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）Cordis 插件 bundle。它通过纯 JS 的 `ssh2` 让模型直接操作已配置的云服务器：执行命令、SFTP 上传下载、直接写远端文件、读取主机信息，全部作为模型可调用的工具，并在危险命令执行前经过人工审批。

- **6 个模型工具**：`cloud_servers`、`cloud_exec`、`cloud_upload`、`cloud_download`、`cloud_write`、`cloud_info`。
- **多认证与连接池**：密码、OpenSSH 私钥（可带口令）与 SSH agent 三种认证；按服务器 id 复用连接，空闲自动回收。
- **跨平台命令包装**：Windows 默认 PowerShell `-EncodedCommand`（UTF-16LE Base64），Linux 默认 bash base64 管道，避免引号、换行与编码破坏命令；Windows 下自动把 CLIXML 错误还原为可读文本。
- **危险命令门禁**：保守的破坏性命令模式表通过 `tools/pre-execute` 返回 `ask`；没有审批服务时拒绝执行而不是放行。
- **配置脱敏**：仓库内的 `cordis.patch.yml` 仅含 `203.0.113.10` 与 `change-me` 占位示例；真实主机、用户名、密码、私钥路径只应写入你本机的 profile 配置。

> 版本：**0.1.0** · 许可证：**Apache-2.0** · 兼容：DeepSeek Harness `0.2.1-rc.5`（已测试） · Node `^22.19.0 || >=24.0.0` · 宿主：Windows / Linux / macOS · 被控端：Windows Server（OpenSSH）与 Linux

### 核心特性

| 能力 | 说明 |
| --- | --- |
| **`cloud_servers`** | 列出已配置服务器；`check: true` 会发起真实 SSH 连接并报告连通性与延迟。 |
| **`cloud_exec`** | 执行一条命令，返回 `stdout`、`stderr`、退出码与耗时；支持按调用覆盖超时与 shell。 |
| **`cloud_upload` / `cloud_download`** | 通过 SFTP 在本机与远端之间双向传输文件；远端路径使用目标系统原生语法。 |
| **`cloud_write`** | 直接把 UTF-8 文本写入远端文件，不需要本机临时文件中转。 |
| **`cloud_info`** | 只读探测主机名、系统版本、CPU 核数、内存、运行时长与磁盘占用。 |
| **连接池** | 按服务器 id 复用 `ssh2.Client` 连接；`idleTimeoutMs` 空闲回收，`connectTimeoutMs` 控制连接超时，`execTimeoutMs` 控制命令超时。 |
| **命令包装器** | Windows 默认 PowerShell（`-EncodedCommand`，UTF-16LE Base64）；Linux 默认 bash（base64 管道）；`shell: auto / powershell / cmd / bash` 可覆盖；Windows 控制台强制 UTF-8。 |
| **输出上限** | `maxOutputBytes` 按流截断，保留头尾并明确报告被省略的字节数，不静默丢输出。 |
| **审批门禁** | 命中 `rm -rf`、`Remove-Item -Recurse`、`format`、`diskpart`、`shutdown`、`bcdedit`、`reg delete`、防火墙 / 服务变更、`curl \| sh` 等模式时请求人工审批；无审批服务则拒绝。 |
| **安全凭据** | 密码与私钥口令字段标记 `role('secret')`，设置界面会打码；插件无遥测，不把凭据写入日志。 |
| **纯 JS 运行依赖** | 唯一运行时依赖 `ssh2`（无需本地编译）；DSH 核心包通过可选 peerDependencies 提供。 |
| **完整工程化** | TypeScript 源码 + `tsdown` 构建产物 `lib/`、`lib/index.d.ts`、54 项 Vitest 测试、GitHub Actions CI 与双语发布包。 |

### 实测验证摘要

在 2026-12-25 的发布前检查中，复用仓库锁定的开发依赖（Node.js 22 + Windows）运行：

- **TypeScript 类型检查**：`tsc --noEmit` —— **通过，0 错误**。
- **Vitest**：`vitest run` —— **54 / 54 通过**，包括命令包装器、CLIXML 解码、危险命令匹配、输出截断、连接池、SFTP 往返、认证方式，以及针对进程内 `ssh2` 服务器的端到端 `SshPool` 测试（含超时命令终止）。
- **构建**：`tsdown` —— **成功**，生成 `lib/index.js` 与 `lib/index.d.ts`。
- **脱敏复核**：示例 `cordis.patch.yml` 已替换为 `203.0.113.10` / `change-me` 占位配置，仓库内无真实主机地址或密码。

完整测试说明见 [docs/TESTING.md](docs/TESTING.md)。

### 系统要求 / Requirements

- **宿主环境**：Windows / Linux / macOS；DeepSeek Harness `0.2.1-rc.5`（已测试），DSH 版本范围 `>=0.2.1-0 <0.3.0`
- **Node.js**：`^22.19.0 || >=24.0.0`
- **被控端**：Windows Server（启用 OpenSSH Server）或 Linux（OpenSSH / sshd）
- **网络**：宿主可访问被控端的 SSH 端口（默认 TCP 22）；被控端需在云安全组放行入站
- **运行时依赖**：`ssh2 ^1.17.0`（纯 JS，无本地编译）
- **开发与测试**：pnpm（`packageManager: pnpm@11.7.0`）、TypeScript 5.9、Vitest 3.2、tsdown

> 不支持在锁屏或安全桌面上代替交互登录；SSH 认证信息由你自行保管，插件不会发起任何遥测或云端同步。

### 安装与启用

#### 方式 A：从源码构建并加入 DSH profile

```sh
pnpm install
pnpm run build
dsh plugin --profile desktop add /absolute/path/to/dsh-plugin-cloud-server
dsh --profile desktop --dump-config | Select-String dsh-plugin-cloud-server
```

安装 bundle 后重启 DSH，新会话中即可看到 `cloud_*` 工具。

#### 方式 B：从 Release 下载完整包

从 [Releases](https://github.com/qiqi0126/dsh-plugin-cloud-server/releases/latest) 下载 `dsh-plugin-cloud-server-v0.1.0.zip` 与 `SHA256SUMS-dsh-plugin-cloud-server.txt`，解压后把目录加入 profile；解压后的 `cordis.patch.yml` 仍是占位示例，需要按下一节填入你自己的服务器信息。

#### 方式 C：在 profile 配置中覆盖

服务器配置写在插件自己的 `cordis.patch.yml`，或在 profile 的 patch 中用同一个 `id` 覆盖（推荐，避免改包目录）：

```yaml
- id: dsh-plugin-cloud-server
  name: dsh-plugin-cloud-server
  config:
    defaultServer: win-server
    connectTimeoutMs: 20000
    execTimeoutMs: 120000
    maxOutputBytes: 65536
    idleTimeoutMs: 300000
    approveDestructive: true
    servers:
      - id: win-server
        name: Example Server (Windows Server 2022)
        host: 203.0.113.10
        port: 22
        username: Administrator
        auth: password        # password | key | agent
        password: 'change-me'
        os: windows           # windows | linux
        shell: auto           # auto | powershell | cmd | bash
        tags: [windows]
```

#### 配置项

| 键 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `servers` | array | `[]` | 模型可操作的服务器列表 |
| `servers[].auth` | string | `password` | `password`（密码）、`key`（OpenSSH 私钥）、`agent`（Pageant / `SSH_AUTH_SOCK`） |
| `servers[].privateKeyPath` | string | — | `auth: key` 时的私钥绝对路径 |
| `servers[].passphrase` | string | — | 加密私钥的口令（标记 secret） |
| `servers[].os` | string | `windows` | 决定默认命令包装器 |
| `servers[].shell` | string | `auto` | 指定解释器：`auto` / `powershell` / `cmd` / `bash` |
| `defaultServer` | string | — | 调用省略 `server` 时使用的服务器 |
| `connectTimeoutMs` | number | `20000` | SSH 连接超时 |
| `execTimeoutMs` | number | `120000` | 默认命令超时 |
| `maxOutputBytes` | number | `65536` | 单路输出字节上限，超出部分中间省略并标注 |
| `idleTimeoutMs` | number | `300000` | 空闲连接回收时间 |
| `approveDestructive` | boolean | `true` | 危险命令是否人工审批 |

### 快速开始

配置好一台服务器并重启 DSH 后，可以直接向模型描述任务，例如：

- “列出我的云服务器并检查 `win-server` 是否在线。”
- “在 `win-server` 上查看 C 盘剩余空间和最近 20 条系统日志。”
- “把本地的 `dist/app.zip` 上传到 `win-server` 的 `C:/deploy/app.zip`，然后解压。”
- “读取 `/etc/nginx/nginx.conf` 并备份到 `/etc/nginx/nginx.conf.bak`。”

#### 服务器端准备（Windows Server）

```powershell
Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0
Start-Service sshd
Set-Service sshd -StartupType Automatic
New-NetFirewallRule -Name sshd -DisplayName "OpenSSH Server" -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort 22
```

再到云控制台安全组放行入站 TCP 22。

#### 服务器端准备（Linux）

确保 `sshd` 运行、当前用户可用密码或公钥登录，并在云安全组放行 SSH 端口；建议使用专用低权限账号与密钥认证。

### 命令速览

本插件没有独立 CLI；以下为模型可调用的 6 个工具及开发命令：

| 分类 | 工具 / 命令 | 作用 |
| --- | --- | --- |
| 服务器 | `cloud_servers` | 列出服务器；`check: true` 检测连通性与延迟 |
| 执行 | `cloud_exec` | 执行一条命令并返回 stdout / stderr / 退出码 / 耗时 |
| 传输 | `cloud_upload` | 通过 SFTP 上传本地文件到远端 |
| 传输 | `cloud_download` | 通过 SFTP 下载远端文件到本地 |
| 写入 | `cloud_write` | 直接将 UTF-8 文本写入远端文件 |
| 信息 | `cloud_info` | 只读探测主机名、系统、CPU、内存、运行时长、磁盘 |
| 开发 | `pnpm run typecheck` | TypeScript 类型检查 |
| 开发 | `pnpm test` | 运行 Vitest 测试套件 |
| 开发 | `pnpm run build` | 用 tsdown 构建 `lib/` |

### 架构总览

```text
模型 / DSH 会话
   │  工具调用（cloud_servers / cloud_exec / cloud_upload / cloud_download / cloud_write / cloud_info）
   ▼
src/tools.ts ── 参数校验 + 结果封装（JSON / 截断 / 可读错误）
   │                     │
   │ pre-execute         ▼
   │ 危险命令审批    src/ssh.ts  SshPool（ssh2）
   │  ask / deny         ├─ 密码 / OpenSSH 私钥 / SSH agent 认证
   │                     ├─ 连接超时、命令超时、空闲回收
   │                     ├─ PowerShell -EncodedCommand / bash base64 包装
   │                     ├─ SFTP 上传下载 + 远端直接写文件
   │                     └─ Windows CLIXML 错误还原、UTF-8 强制
   ▼
src/config.ts ── Schemastery 配置 schema（password / passphrase 标记 secret）
src/command.ts ── bundle 注册、命令与工具装配
```

- **`src/ssh.ts`**：`SshPool` 按服务器 id 维护连接；统一处理认证、命令包装、超时与 SFTP。PowerShell 命令经 `-EncodedCommand`（UTF-16LE Base64）传递；bash 经 base64 管线执行；Windows 控制台强制 UTF-8，CLIXML 错误自动还原。
- **`src/tools.ts`**：注册 6 个工具；维护破坏性命令模式表并返回 `ask`；对输出按字节上限截断并在中间标注省略字节数。
- **`src/config.ts`**：Schemastery 配置 schema；`password` 与 `passphrase` 标记 `role('secret')`。
- **`src/command.ts` / `src/index.ts`**：bundle 注册与导出；`lib/` 为 `tsdown` 构建产物（ESM + `.d.ts`）。
- 更多设计权衡与数据流见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

### 安全与可靠性

- **凭据只在本地**：SSH 主机、用户名、密码与私钥路径只应写入你本机的 profile 配置；仓库中的 `cordis.patch.yml` 仅含 `203.0.113.10` / `change-me` 占位示例。
- **审批门禁默认开启**：`approveDestructive: true` 时，破坏性命令通过 `tools/pre-execute` 返回 `ask`；没有审批服务时直接拒绝，而不是放行。
- **最小权限建议**：为插件创建专用低权限 SSH 账号，优先使用密钥认证；仅在必要时使用管理员账号，并在云安全组限制来源 IP。
- **命令与编码安全**：编码后的命令包装避免引号 / 换行注入导致的命令损坏；输出按字节截断并明确标注省略量，避免静默丢信息。
- **无遥测无回传**：插件不发起遥测、不上传配置或输出到第三方；连接仅指向你配置的服务器。
- **输出与错误可读**：PowerShell 在 SSH 管道下输出的 CLIXML 会被还原为普通文本，错误信息包含退出码与 stderr 摘要。
- **漏洞报告**：安全问题请按 [SECURITY.md](SECURITY.md) 私下报告，不要在公开 Issue 粘贴真实主机或凭据。

### 目录结构

```text
dsh-plugin-cloud-server/
├── src/                       # TypeScript 源码
│   ├── index.ts               # 插件导出
│   ├── command.ts             # bundle 注册与装配
│   ├── config.ts              # Schemastery 配置 schema（secret 字段）
│   ├── ssh.ts                 # SshPool、命令包装、SFTP、超时
│   └── tools.ts               # 6 个模型工具与危险命令审批
├── lib/                       # tsdown 构建产物（ESM index.js + index.d.ts）
├── tests/index.test.ts        # Vitest：54 项单元与端到端测试
├── locale/                    # en.json / zh.json 插件菜单文案
├── docs/                      # ARCHITECTURE.md / TESTING.md / FAQ.md（中英双语）
├── assets/icon.png            # 512×512 项目图标
├── cordis.patch.yml           # bundle 配置（仅含占位示例）
├── icon.svg                   # DSH 插件图标
├── package.json / pnpm-lock.yaml / pnpm-workspace.yaml
├── tsconfig.json / tsdown.config.mjs / vitest.config.ts / .npmrc
├── README.md                  # 本文件（中英双语）
├── README-zh.md / README-es.md / README-hi.md / README-pt.md
├── CHANGELOG.md / CONTRIBUTING.md / SECURITY.md / AGENTS.md
├── LICENSE                    # Apache License 2.0 全文
└── .github/                   # CI 工作流、Issue 与 PR 模板
```

### 文档索引

| 文档 | 内容 | 语言 |
| --- | --- | --- |
| [README-zh.md](README-zh.md) | 原中文详细说明（配置、工具、安全、开发） | 简体中文 |
| [README-es.md](README-es.md) / [README-hi.md](README-hi.md) / [README-pt.md](README-pt.md) | 西班牙语 / 印地语 / 葡萄牙语说明 | ES / HI / PT |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 组件、连接池、命令包装、审批与数据流 | 中英双语 |
| [docs/TESTING.md](docs/TESTING.md) | 测试矩阵、实际运行结果与覆盖范围 | 中英双语 |
| [docs/FAQ.md](docs/FAQ.md) | 乱码、CLIXML、审批拒绝、多服务器、私钥与 Linux 远端 | 中英双语 |
| [CHANGELOG.md](CHANGELOG.md) | 版本记录、验证结果与脱敏说明 | 中英双语 |
| [CONTRIBUTING.md](CONTRIBUTING.md) | 贡献流程、双语同步与安全要求 | 中英双语 |
| [SECURITY.md](SECURITY.md) | 安全模型、凭据边界与漏洞报告 | 中英双语 |
| [AGENTS.md](AGENTS.md) | 面向 AI 编程代理的仓库约定 | 中英双语 |
| [LICENSE](LICENSE) | Apache License 2.0 全文 | English |

### 开发与测试

```sh
pnpm install
pnpm run typecheck
pnpm test
pnpm run build
```

- **测试**：`tests/index.test.ts` 使用进程内 `ssh2` 服务器完成真实 `SshPool` 端到端测试，不需要任何云主机或真实凭据。
- **CI**：`.github/workflows/ci.yml` 在 `ubuntu-latest` 上启用 corepack + pnpm 11.7.0，依次执行 `pnpm install --frozen-lockfile`、`typecheck`、`test`、`build`。
- **修改约定**：改工具参数或返回字段时同步更新 `src/tools.ts`、测试与 README / `docs/`；改配置 schema 时同步 `README-zh.md` 与 `cordis.patch.yml` 占位示例；中英文文档必须同步。
- **提交前**：确保 `git diff --check` 无空白错误、无真实主机或密码、`pnpm test` 全部通过。

### 已知限制与注意事项

- **网络与服务器依赖**：所有操作都要求宿主能访问目标 SSH 端口，且被控端 `sshd` 正常运行并在安全组放行；插件不会替你开通服务器或配置防火墙。
- **审批依赖会话能力**：命中危险命令清单时返回 `ask`；若宿主会话没有审批服务会直接拒绝。`approveDestructive: false` 会关闭该门禁，请自行评估风险。
- **命令输出有上限**：`maxOutputBytes` 默认 64 KiB / 流，超出部分中间省略并标注；需要完整日志时用 `cloud_download` 拉取文件。
- **Windows 编码差异**：自定义 `shell: cmd` 时需自行 `chcp 65001`；默认 `os: windows` / `shell: auto` 已强制 UTF-8 控制台。
- **不提供交互式 Shell**：`cloud_exec` 每次执行一条命令；需要多步交互或长驻进程时请用单条脚本或服务管理工具。
- **密码明文配置风险**：DSH 配置中的密码虽在 UI 打码，但本机配置文件中仍是敏感数据；优先使用密钥或 agent 认证，并限制配置文件权限。
- **未在真实公网主机上重跑**：本次发布测试全部基于进程内模拟 SSH 服务器；真实云主机行为受网络、系统版本与 OpenSSH 配置影响。

### 贡献与反馈

欢迎提交 Issue 与 Pull Request。提交前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md)、[SECURITY.md](SECURITY.md) 与 [AGENTS.md](AGENTS.md)，保持中英文文档同步，附上复现步骤、DSH 版本、Node 版本与脱敏后的错误输出。请勿在 Issue 中粘贴真实主机地址、用户名、密码或私钥。安全漏洞请通过 GitHub 私密漏洞报告渠道反馈。

### 许可证

本项目采用 [Apache License 2.0](LICENSE) 开源，`LICENSE` 包含完整许可证全文。Copyright © 2026 qiqi0126。

### 免责声明

本插件会通过 SSH 在远程服务器上执行命令、上传下载文件并写入文件，具有真实的系统改动能力。使用者应确保自己拥有操作目标服务器的授权，并对命令内容、审批决定、账号权限、网络暴露面与数据备份负责。作者不对因误操作、危险命令、服务器配置错误、数据丢失、服务中断或第三方平台行为造成的任何损失承担责任。请先在测试环境验证，再用于生产服务器。

---

## English

### Overview

**DSH Cloud Server (`dsh-plugin-cloud-server`)** is a [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) Cordis plugin bundle. Using the pure-JavaScript `ssh2` library, it lets the model directly operate configured cloud servers: run commands, upload and download files over SFTP, write remote files and inspect hosts — all as model tools, with a human approval gate in front of destructive commands.

- **Six model tools**: `cloud_servers`, `cloud_exec`, `cloud_upload`, `cloud_download`, `cloud_write`, `cloud_info`.
- **Multiple auth modes and pooling**: password, OpenSSH private key (with optional passphrase) and SSH agent; connections are pooled per server id and evicted when idle.
- **Cross-platform command wrappers**: Windows defaults to PowerShell `-EncodedCommand` (UTF-16LE base64), Linux to a bash base64 pipeline, so quotes, newlines and encodings cannot corrupt commands; CLIXML errors from PowerShell over SSH pipes are unwrapped back to readable text.
- **Destructive-command gate**: a conservative pattern list returns `ask` from `tools/pre-execute`; without an approval service the call is denied instead of running.
- **Sanitized config**: the repository's `cordis.patch.yml` contains only the `203.0.113.10` / `change-me` placeholder example; real hosts, usernames, passwords and key paths belong only in your local profile config.

> Version: **0.1.0** · License: **Apache-2.0** · Compatibility: DeepSeek Harness `0.2.1-rc.5` (tested) · Node `^22.19.0 || >=24.0.0` · Host: Windows / Linux / macOS · Remotes: Windows Server (OpenSSH) and Linux

### Key Features

| Capability | Details |
| --- | --- |
| **`cloud_servers`** | Lists configured servers; `check: true` opens a real SSH connection and reports reachability and latency. |
| **`cloud_exec`** | Runs one command and returns `stdout`, `stderr`, exit code and duration; per-call overrides for timeout and shell. |
| **`cloud_upload` / `cloud_download`** | SFTP transfers in both directions; remote paths use the target OS native syntax. |
| **`cloud_write`** | Writes UTF-8 text directly to a remote file without a local temp file. |
| **`cloud_info`** | Read-only probe of hostname, OS version, CPU cores, memory, uptime and disk usage. |
| **Connection pool** | Reuses one `ssh2.Client` per server id; `idleTimeoutMs` evicts idle connections, `connectTimeoutMs` bounds connects and `execTimeoutMs` bounds commands. |
| **Command wrappers** | Windows defaults to PowerShell (`-EncodedCommand`, UTF-16LE base64); Linux to bash (base64 pipeline); `shell: auto / powershell / cmd / bash` overrides; Windows console is forced to UTF-8. |
| **Output cap** | `maxOutputBytes` caps each stream, keeps head and tail and reports the elided byte count explicitly — no silent truncation. |
| **Approval gate** | Matches `rm -rf`, `Remove-Item -Recurse`, `format`, `diskpart`, `shutdown`, `bcdedit`, `reg delete`, firewall/service changes, `curl \| sh` and similar patterns; asks for approval, and denies without an approval service. |
| **Credential safety** | Password and passphrase fields are marked `role('secret')` so the settings UI masks them; the plugin sends no telemetry and does not log credentials. |
| **Pure-JS runtime dependency** | The only runtime dependency is `ssh2` (no native build); DSH core packages are optional peerDependencies. |
| **Complete engineering setup** | TypeScript sources, `tsdown` build output `lib/` + `lib/index.d.ts`, 54 Vitest tests, GitHub Actions CI and a bilingual release package. |

### Verified Test Summary

Pre-release checks on 2026-12-25 reused the locked devDependencies (Node.js 22 on Windows):

- **TypeScript type check**: `tsc --noEmit` — **passed, 0 errors**.
- **Vitest**: `vitest run` — **54 / 54 passed**, covering command wrappers, CLIXML decoding, destructive-pattern matching, output truncation, connection pooling, SFTP round-trips, authentication and an end-to-end `SshPool` run against an in-process `ssh2` server (including killing a command that exceeds its deadline).
- **Build**: `tsdown` — **succeeded**, producing `lib/index.js` and `lib/index.d.ts`.
- **Sanitization check**: the example `cordis.patch.yml` uses the `203.0.113.10` / `change-me` placeholder config; the repository holds no real host address or password.

See [docs/TESTING.md](docs/TESTING.md) for the full testing notes.

### 系统要求 / Requirements

- **Host**: Windows / Linux / macOS; DeepSeek Harness `0.2.1-rc.5` (tested), DSH range `>=0.2.1-0 <0.3.0`
- **Node.js**: `^22.19.0 || >=24.0.0`
- **Remotes**: Windows Server with OpenSSH Server enabled, or Linux with OpenSSH / sshd
- **Network**: the host must reach each server's SSH port (default TCP 22); open it in the cloud security group
- **Runtime dependency**: `ssh2 ^1.17.0` (pure JS, no native compile)
- **Development and testing**: pnpm (`packageManager: pnpm@11.7.0`), TypeScript 5.9, Vitest 3.2, tsdown

> The plugin does not replace interactive login on lock screens or secure desktops, and it never sends telemetry or syncs credentials to the cloud.

### Installation

#### Option A — Build from source and add to a DSH profile

```sh
pnpm install
pnpm run build
dsh plugin --profile desktop add /absolute/path/to/dsh-plugin-cloud-server
dsh --profile desktop --dump-config | Select-String dsh-plugin-cloud-server
```

Restart DSH after installing the bundle; the `cloud_*` tools appear in the next session.

#### Option B — Download the release package

Download `dsh-plugin-cloud-server-v0.1.0.zip` and `SHA256SUMS-dsh-plugin-cloud-server.txt` from [Releases](https://github.com/qiqi0126/dsh-plugin-cloud-server/releases/latest), extract and add the folder to your profile. The bundled `cordis.patch.yml` is still the placeholder example — fill in your own server details as described below.

#### Option C — Override in profile config

Server config lives in the plugin's own `cordis.patch.yml`, or in a profile patch row overriding the same `id` (recommended, so package files stay untouched):

```yaml
- id: dsh-plugin-cloud-server
  name: dsh-plugin-cloud-server
  config:
    defaultServer: win-server
    connectTimeoutMs: 20000
    execTimeoutMs: 120000
    maxOutputBytes: 65536
    idleTimeoutMs: 300000
    approveDestructive: true
    servers:
      - id: win-server
        name: Example Server (Windows Server 2022)
        host: 203.0.113.10
        port: 22
        username: Administrator
        auth: password        # password | key | agent
        password: 'change-me'
        os: windows           # windows | linux
        shell: auto           # auto | powershell | cmd | bash
        tags: [windows]
```

#### Configuration keys

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `servers` | array | `[]` | Servers the model may target |
| `servers[].auth` | string | `password` | `password`, `key` (OpenSSH private key) or `agent` (Pageant / `SSH_AUTH_SOCK`) |
| `servers[].privateKeyPath` | string | — | Absolute path to the private key for `auth: key` |
| `servers[].passphrase` | string | — | Passphrase for an encrypted key (marked secret) |
| `servers[].os` | string | `windows` | Selects the default command wrapper |
| `servers[].shell` | string | `auto` | Interpreter override: `auto` / `powershell` / `cmd` / `bash` |
| `defaultServer` | string | — | Server used when a call omits `server` |
| `connectTimeoutMs` | number | `20000` | SSH connect timeout |
| `execTimeoutMs` | number | `120000` | Default command deadline |
| `maxOutputBytes` | number | `65536` | Per-stream cap; the middle is elided with a marker |
| `idleTimeoutMs` | number | `300000` | Idle pooled connection timeout |
| `approveDestructive` | boolean | `true` | Ask the user before destructive commands |

### Quick Start

With one server configured and DSH restarted, describe tasks directly, for example:

- “List my cloud servers and check whether `win-server` is reachable.”
- “Show free space on C: and the last 20 system log entries on `win-server`.”
- “Upload local `dist/app.zip` to `C:/deploy/app.zip` on `win-server`, then extract it.”
- “Read `/etc/nginx/nginx.conf` and back it up to `/etc/nginx/nginx.conf.bak`.”

#### Server-side preparation (Windows Server)

```powershell
Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0
Start-Service sshd
Set-Service sshd -StartupType Automatic
New-NetFirewallRule -Name sshd -DisplayName "OpenSSH Server" -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort 22
```

Then allow inbound TCP 22 in the cloud security group.

#### Server-side preparation (Linux)

Ensure `sshd` runs, your user can log in with a password or public key, and the cloud security group allows the SSH port. A dedicated low-privilege account with key authentication is recommended.

### Command Overview

The plugin has no standalone CLI; these are the six model tools plus development commands:

| Category | Tool / command | Purpose |
| --- | --- | --- |
| Servers | `cloud_servers` | List servers; `check: true` tests reachability and latency |
| Execute | `cloud_exec` | Run one command and return stdout / stderr / exit code / duration |
| Transfer | `cloud_upload` | Upload a local file to the server over SFTP |
| Transfer | `cloud_download` | Download a remote file to the local machine over SFTP |
| Write | `cloud_write` | Write UTF-8 text directly to a remote file |
| Info | `cloud_info` | Read-only hostname, OS, CPU, memory, uptime and disk probe |
| Develop | `pnpm run typecheck` | TypeScript type check |
| Develop | `pnpm test` | Run the Vitest suite |
| Develop | `pnpm run build` | Build `lib/` with tsdown |

### Architecture Overview

```text
Model / DSH session
   │  tool calls (cloud_servers / cloud_exec / cloud_upload / cloud_download / cloud_write / cloud_info)
   ▼
src/tools.ts ── argument validation + result shaping (JSON / truncation / readable errors)
   │                     │
   │ pre-execute         ▼
   │ destructive gate  src/ssh.ts  SshPool (ssh2)
   │  ask / deny         ├─ password / OpenSSH key / SSH agent auth
   │                     ├─ connect, command and idle timeouts
   │                     ├─ PowerShell -EncodedCommand / bash base64 wrappers
   │                     ├─ SFTP upload/download + direct remote file write
   │                     └─ Windows CLIXML error unwrapping, forced UTF-8
   ▼
src/config.ts ── Schemastery schema (password / passphrase marked secret)
src/command.ts ── bundle registration and tool wiring
```

- **`src/ssh.ts`**: `SshPool` keeps connections per server id and centralizes auth, wrappers, timeouts and SFTP. PowerShell commands travel as `-EncodedCommand` (UTF-16LE base64); bash runs through a base64 pipeline; the Windows console is forced to UTF-8 and CLIXML errors are unwrapped.
- **`src/tools.ts`**: registers the six tools, owns the destructive-pattern table returning `ask`, and caps output per stream while reporting elided bytes.
- **`src/config.ts`**: Schemastery schema; `password` and `passphrase` carry `role('secret')`.
- **`src/command.ts` / `src/index.ts`**: bundle registration and exports; `lib/` is the `tsdown` output (ESM + `.d.ts`).
- See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for trade-offs and data flow.

### Security & Reliability

- **Credentials stay local**: SSH hosts, usernames, passwords and key paths belong only in your local profile config; the repository's `cordis.patch.yml` contains only the `203.0.113.10` / `change-me` placeholder.
- **Approval gate on by default**: with `approveDestructive: true`, destructive commands return `ask` from `tools/pre-execute`; with no approval service they are denied rather than run.
- **Least privilege**: create a dedicated low-privilege SSH account, prefer key auth, use an administrator only when required, and restrict source IPs in the cloud security group.
- **Command and encoding safety**: encoded wrappers prevent quoting or newline corruption; output caps report elided bytes instead of silently dropping data.
- **No telemetry**: the plugin sends no analytics and uploads no config or output; connections go only to servers you configure.
- **Readable errors**: PowerShell CLIXML over SSH pipes is unwrapped to plain text; errors include exit codes and stderr summaries.
- **Vulnerability reporting**: report security issues privately per [SECURITY.md](SECURITY.md); never paste real hosts or credentials into a public issue.

### Repository Layout

```text
dsh-plugin-cloud-server/
├── src/                       # TypeScript sources
│   ├── index.ts               # plugin exports
│   ├── command.ts             # bundle registration and wiring
│   ├── config.ts              # Schemastery schema (secret fields)
│   ├── ssh.ts                 # SshPool, wrappers, SFTP, timeouts
│   └── tools.ts               # six model tools + destructive-command gate
├── lib/                       # tsdown output (ESM index.js + index.d.ts)
├── tests/index.test.ts        # Vitest: 54 unit and end-to-end tests
├── locale/                    # en.json / zh.json menu strings
├── docs/                      # ARCHITECTURE.md / TESTING.md / FAQ.md (bilingual)
├── assets/icon.png            # 512×512 project icon
├── cordis.patch.yml           # bundle config (placeholder example only)
├── icon.svg                   # DSH plugin icon
├── package.json / pnpm-lock.yaml / pnpm-workspace.yaml
├── tsconfig.json / tsdown.config.mjs / vitest.config.ts / .npmrc
├── README.md                  # This file (bilingual)
├── README-zh.md / README-es.md / README-hi.md / README-pt.md
├── CHANGELOG.md / CONTRIBUTING.md / SECURITY.md / AGENTS.md
├── LICENSE                    # Full Apache License 2.0 text
└── .github/                   # CI workflow, issue and PR templates
```

### Documentation Index

| Document | Contents | Language |
| --- | --- | --- |
| [README-zh.md](README-zh.md) | Original detailed Chinese guide (config, tools, security, development) | 简体中文 |
| [README-es.md](README-es.md) / [README-hi.md](README-hi.md) / [README-pt.md](README-pt.md) | Spanish / Hindi / Portuguese guides | ES / HI / PT |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Components, connection pool, wrappers, approval and data flow | 中文 + English |
| [docs/TESTING.md](docs/TESTING.md) | Test matrix, actual results and coverage | 中文 + English |
| [docs/FAQ.md](docs/FAQ.md) | Garbled output, CLIXML, approval denial, multiple servers, keys and Linux remotes | 中文 + English |
| [CHANGELOG.md](CHANGELOG.md) | Version history, verification results and sanitization notes | 中文 + English |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Contribution flow, bilingual sync and security rules | 中文 + English |
| [SECURITY.md](SECURITY.md) | Security model, credential boundaries and reporting | 中文 + English |
| [AGENTS.md](AGENTS.md) | Repository conventions for AI coding agents | 中文 + English |
| [LICENSE](LICENSE) | Full Apache License 2.0 text | English |

### Development & Testing

```sh
pnpm install
pnpm run typecheck
pnpm test
pnpm run build
```

- **Tests**: `tests/index.test.ts` runs a real `SshPool` end-to-end test against an in-process `ssh2` server — no cloud host or real credentials needed.
- **CI**: `.github/workflows/ci.yml` enables corepack + pnpm 11.7.0 on `ubuntu-latest` and runs `pnpm install --frozen-lockfile`, `typecheck`, `test` and `build`.
- **Editing conventions**: when changing tool arguments or result fields, update `src/tools.ts`, tests and README / `docs/`; when changing the config schema, sync `README-zh.md` and the placeholder `cordis.patch.yml`; keep Chinese and English docs in sync.
- **Before committing**: `git diff --check` clean, no real hosts or passwords, and `pnpm test` fully green.

### Known Limitations

- **Network and server dependency**: every operation requires the host to reach the SSH port, a running `sshd` and a cloud security-group rule; the plugin does not provision servers or firewalls.
- **Approval depends on session capability**: destructive commands return `ask`, and are denied outright when no approval service exists. Setting `approveDestructive: false` disables the gate — evaluate the risk yourself.
- **Capped output**: `maxOutputBytes` defaults to 64 KiB per stream; the middle is elided with a marker. Use `cloud_download` for full logs.
- **Windows encoding differences**: with a custom `shell: cmd`, run `chcp 65001` yourself; the default `os: windows` / `shell: auto` already forces a UTF-8 console.
- **No interactive shell**: `cloud_exec` runs one command per call; for multi-step interactive or long-running processes use a single script or a service manager.
- **Plaintext config risk**: passwords are masked in the UI but remain sensitive data in the local config file; prefer key or agent auth and restrict file permissions.
- **Not re-tested on a real public host**: publication tests used an in-process SSH server; real cloud hosts depend on network, OS version and OpenSSH configuration.

### Contributing & Feedback

Issues and Pull Requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md) and [AGENTS.md](AGENTS.md) first, keep Chinese and English docs in sync, and include reproduction steps, DSH version, Node version and redacted error output. Never paste real host addresses, usernames, passwords or private keys into an issue. Report vulnerabilities through GitHub private vulnerability reporting.

### License

Released under the [Apache License 2.0](LICENSE); `LICENSE` contains the complete license text. Copyright © 2026 qiqi0126.

### Disclaimer

This plugin runs commands, transfers files and writes files on remote servers over SSH and therefore has real system-changing capability. Users must ensure they are authorized to operate each target server and are responsible for commands, approval decisions, account permissions, network exposure and backups. The authors accept no liability for loss caused by misuse, destructive commands, server misconfiguration, data loss, service interruption or third-party platform behavior. Validate in a test environment before using it on production servers.

---

## 更多项目 · More Projects

**qiqi0126** 持续发布 DeepSeek Harness 插件、Windows 桌面自动化、Agent 技能与独立游戏。浏览全部项目与中英双语介绍：[github.com/qiqi0126](https://github.com/qiqi0126)

**qiqi0126** keeps shipping DeepSeek Harness plugins, Windows desktop automation, agent skills and indie games. Browse every project with bilingual docs at [github.com/qiqi0126](https://github.com/qiqi0126).
