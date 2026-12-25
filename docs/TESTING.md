# 测试说明 · Testing

## 简体中文

测试位于 `tests/index.test.ts`（Vitest），不需要真实云主机：测试在进程内启动一个 `ssh2` 服务器验证端到端流程。

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| TypeScript 类型检查 | `pnpm run typecheck`（`tsc --noEmit`） | 通过（0 错误） |
| 单元与端到端测试 | `pnpm test`（`vitest run`） | **54 / 54 通过** |
| 构建 | `pnpm run build`（`tsdown`） | 通过，生成 `lib/` |
| 配置脱敏 | 人工 + 密钥扫描 | 仅含 `203.0.113.10` / `change-me` 占位 |

测试覆盖：命令包装器（PowerShell / bash / cmd）、CLIXML 解码、危险命令匹配、输出截断与省略标记、连接池复用与超时、SFTP 往返、认证方式，以及针对进程内 SSH 服务器的真实 `SshPool` 端到端测试。完整列表以 `tests/index.test.ts` 为准。

发布前复跑环境：Node.js 22 + Windows，复用项目锁定的 devDependencies（Vitest 3.2.7、TypeScript 5.9.x、tsdown）。

## English

Tests live in `tests/index.test.ts` (Vitest) and need no real cloud host: an in-process `ssh2` server exercises the end-to-end path.

| Check | Command | Result |
| --- | --- | --- |
| TypeScript type check | `pnpm run typecheck` (`tsc --noEmit`) | passed (0 errors) |
| Unit and end-to-end tests | `pnpm test` (`vitest run`) | **54 / 54 passed** |
| Build | `pnpm run build` (`tsdown`) | passed, wrote `lib/` |
| Config sanitization | review + secret scan | only `203.0.113.10` / `change-me` placeholders |

Coverage includes command wrappers (PowerShell / bash / cmd), CLIXML decoding, destructive-command matching, output truncation markers, pool reuse and timeouts, SFTP round-trips, authentication methods and a real `SshPool` against an in-process SSH server. See `tests/index.test.ts` for the authoritative list.

Pre-release environment: Node.js 22 on Windows with the locked devDependencies (Vitest 3.2.7, TypeScript 5.9.x, tsdown).
