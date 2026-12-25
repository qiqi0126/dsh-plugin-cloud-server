# dsh-plugin-cloud-server

让 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）**直接操控云服务器**：通过 SSH 在服务器上执行命令、上传下载文件、直接写配置文件、读取主机信息——全部是模型可调用的工具，危险命令执行前会弹出人工审批。

## 兼容性

| 项目 | 状态 |
|---|---|
| Harness | DeepSeek Harness `0.2.1-rc.5`（已实测） |
| Node | `^22.19.0 \|\| >=24.0.0` |
| 平台 | 宿主：Windows / Linux / macOS；被控端：Windows Server（OpenSSH）与 Linux |
| 运行依赖 | `ssh2`（纯 JS，无需本地编译） |

## 工具一览

| 工具 | 作用 |
|---|---|
| `cloud_servers` | 列出已配置服务器；`check: true` 会真正建立 SSH 连接并报告连通性与延迟。 |
| `cloud_exec` | 执行一条命令；Windows 默认走 PowerShell（`-EncodedCommand`），Linux 默认走 bash（base64 包装）。返回 stdout、stderr、退出码、耗时。 |
| `cloud_upload` | 通过 SFTP 把本地文件上传到服务器。 |
| `cloud_download` | 通过 SFTP 把服务器文件下载到本地。 |
| `cloud_write` | 直接把 UTF-8 文本写到服务器文件，不需要本地临时文件。 |
| `cloud_info` | 主机名、系统版本、CPU 核数、内存、运行时长、磁盘占用（只读探测）。 |

## 安装

```sh
pnpm install && pnpm run build
dsh plugin --profile desktop add /绝对路径/dsh-plugin-cloud-server
dsh --profile desktop --dump-config | Select-String dsh-plugin-cloud-server
```

bundle 安装后重启 DSH，新会话里工具才会出现。

## 配置

服务器配置写在插件自己的 `cordis.patch.yml` 里，或者在 profile 的 patch 中用同一个 `id` 覆盖：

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
        name: Windows Server 2022
        host: 203.0.113.10
        port: 22
        username: Administrator
        auth: password        # password | key | agent
        password: '请改成真实密码'
        os: windows           # windows | linux
        shell: auto           # auto | powershell | cmd | bash
        tags: [windows]
```

| 键 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `servers` | array | `[]` | 模型可操作的服务器列表 |
| `servers[].auth` | string | `password` | `password`（密码）、`key`（OpenSSH 私钥）、`agent`（Pageant / `SSH_AUTH_SOCK`） |
| `servers[].privateKeyPath` | string | — | `auth: key` 时的私钥绝对路径 |
| `servers[].os` | string | `windows` | 决定默认命令包装器 |
| `servers[].shell` | string | `auto` | 指定解释器 |
| `defaultServer` | string | — | 调用省略 `server` 时使用的服务器 |
| `connectTimeoutMs` | number | `20000` | SSH 连接超时 |
| `execTimeoutMs` | number | `120000` | 默认命令超时 |
| `maxOutputBytes` | number | `65536` | 单路输出字节上限，超出部分中间省略并标注 |
| `idleTimeoutMs` | number | `300000` | 空闲连接回收时间 |
| `approveDestructive` | boolean | `true` | 危险命令是否人工审批 |

## 安全设计

- `cloud_exec` 会匹配一份保守的危险命令清单（`rm -rf`、`Remove-Item -Recurse`、`format`、`diskpart`、`shutdown`、`bcdedit`、`reg delete`、防火墙/服务变更、`curl | sh` 等），命中后从 `tools/pre-execute` 返回 `ask`；没有审批服务时**拒绝执行而非放行**。
- 凭据来自插件配置；密码字段标了 `role('secret')`，设置界面会打码。本仓库的 `cordis.patch.yml` 只含 `203.0.113.10` / `change-me` 占位示例，**真实主机与密码请写进你本机的 profile 配置，切勿提交到公开仓库**。
- 命令经过包装，不会因引号或编码被破坏：PowerShell 走 `-EncodedCommand`（UTF-16LE base64），bash 走 base64 管道，Windows 控制台强制 UTF-8；PowerShell 在 SSH 管道下会把错误流写成 CLIXML，插件会自动还原为可读文本。
- 输出按字节截断，但不会静默截断：会报告被省略的字节数。

## 服务器端准备（Windows Server）

```powershell
Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0
Start-Service sshd
Set-Service sshd -StartupType Automatic
New-NetFirewallRule -Name sshd -DisplayName "OpenSSH Server" -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort 22
```

再到云控制台安全组放行入站 TCP 22。

## 开发

```sh
pnpm install
pnpm run typecheck
pnpm test
pnpm run build
```

`tests/` 覆盖命令包装器、危险命令匹配、输出截断与解码，以及针对**进程内 `ssh2` 服务器**的真实端到端 `SshPool` 测试（密码认证、命令执行、SFTP 往返，不需要云主机）。

## License

[Apache License 2.0](LICENSE) © 2026 dsh-plugin-cloud-server contributors.
