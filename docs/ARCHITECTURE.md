# 架构说明 · Architecture

## 简体中文

`dsh-plugin-cloud-server` 是 DeepSeek Harness（DSH）的 Cordis 插件 bundle：`src/` 是 TypeScript 源码，`tsdown` 构建到 `lib/index.js`（ESM）并生成 `lib/index.d.ts`。插件在 `apply(ctx)` 中注册 6 个模型工具，并使用一个按服务器 id 复用的 `SshPool` 管理 SSH 连接。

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

### 关键设计

- **连接复用**：同一服务器 id 复用一条 `ssh2.Client`；空闲超过 `idleTimeoutMs` 自动关闭，下一次调用按需重连。
- **命令包装**：Windows 默认 PowerShell，经 `-EncodedCommand`（UTF-16LE Base64）传递，避免引号、换行与编码问题；Linux 默认 bash，经 base64 管道执行。`shell: auto | powershell | cmd | bash` 可覆盖。
- **输出上限**：`maxOutputBytes` 按流截断，保留头尾并在中间插入省略标记与被省略字节数，避免静默丢输出。
- **审批门禁**：`src/tools.ts` 维护保守的危险命令模式表，命中后从 `tools/pre-execute` 返回 `ask`；没有审批服务时拒绝执行。
- **配置安全**：密码与私钥口令字段使用 `role('secret')`；示例 `cordis.patch.yml` 仅包含占位地址与 `change-me`。
- **依赖边界**：运行时只依赖 `ssh2`（纯 JS）；DSH 核心包通过 peerDependencies 提供，插件不打包宿主代码。

## English

`dsh-plugin-cloud-server` is a Cordis plugin bundle for DeepSeek Harness (DSH): `src/` holds TypeScript sources and `tsdown` builds `lib/index.js` (ESM) plus `lib/index.d.ts`. In `apply(ctx)` it registers six model tools and uses one `SshPool` keyed by server id.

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

Key decisions: pooled connections per server id with idle eviction; encoded command wrappers so quoting cannot corrupt commands; per-stream byte caps that report elided bytes; a conservative destructive-command list returning `ask` from `tools/pre-execute` and denying without an approval service; secret-marked credential fields; a single pure-JS runtime dependency (`ssh2`) with DSH packages supplied as peer dependencies.
