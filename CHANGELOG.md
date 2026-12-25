# Changelog · 更新日志

All notable changes to **Cloud Server** are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

本项目的重要变更均记录于此，格式参考 Keep a Changelog 与语义化版本。

## [0.1.0] — 2026-12-25

### Added / 新增

- 6 个模型工具：`cloud_servers`、`cloud_exec`、`cloud_upload`、`cloud_download`、`cloud_write`、`cloud_info`。
- 基于 `ssh2` 的连接池、密码 / 私钥 / agent 三种认证、命令超时与空闲回收。
- PowerShell `-EncodedCommand` 与 bash base64 包装、CLIXML 错误还原、按字节输出截断并标注省略量。
- 危险命令人工审批清单（`rm -rf`、`format`、`diskpart`、`shutdown`、`reg delete`、`curl | sh` 等），无审批服务时默认拒绝。
- 示例 `cordis.patch.yml` 只保留 `203.0.113.10` / `change-me` 占位配置，不包含任何真实主机或密码。

- Six model tools: `cloud_servers`, `cloud_exec`, `cloud_upload`, `cloud_download`, `cloud_write`, `cloud_info`.
- `ssh2` connection pool with password / private-key / agent auth, command timeouts and idle eviction.
- PowerShell `-EncodedCommand` and bash base64 wrappers, CLIXML error unwrapping, byte-capped output that reports elided bytes.
- Human approval list for destructive commands (`rm -rf`, `format`, `diskpart`, `shutdown`, `reg delete`, `curl | sh`, ...); denied by default without an approval service.
- The example `cordis.patch.yml` contains only the `203.0.113.10` / `change-me` placeholder config — no real host or password.

### Verified / 验证

- TypeScript 类型检查通过（`tsc --noEmit`）。
- Vitest：**54 / 54 通过**，包含进程内 `ssh2` 服务器的端到端连接、命令与 SFTP 测试。
- `tsdown` 构建成功，产物写入 `lib/`。
- 公开配置已脱敏，仓库内无真实凭据。

### Documentation / 文档

- 统一为 `local-desktop-control` 风格的中英双语 README 与配套文档；README 图片使用 jsDelivr CDN 地址，避免 `raw.githubusercontent.com` 不可达导致裂图。
- Bilingual README unified with the `local-desktop-control` template; README images use jsDelivr CDN URLs so they load even when `raw.githubusercontent.com` is unreachable.
- Public release sanitized: personal paths, real server credentials, private session logs and backups removed.
