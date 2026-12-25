# Security Policy · 安全策略

## 支持范围 / Supported versions

| 版本 / Version | 支持 / Supported |
| --- | --- |
| 0.1.0（最新 / latest） | ✅ |
| 更早版本 / Older versions | ❌ |

## 安全模型 / Security model

SSH 主机、用户名、密码与私钥路径只应写进你本机的 profile 配置；插件配置中的密码字段标记为 `secret`，设置界面会打码。仓库自带的 `cordis.patch.yml` 仅为占位示例。危险命令默认要求审批，没有审批服务时直接拒绝；插件不发起遥测，也不把凭据写入日志。

SSH hosts, usernames, passwords and private-key paths belong only in your local profile configuration. Password fields are marked `secret` so the settings UI masks them; the bundled `cordis.patch.yml` is a placeholder example only. Destructive commands require approval and are denied when no approval service is available; the plugin sends no telemetry and does not log credentials.

## 报告漏洞 / Reporting a vulnerability

请使用 GitHub 的私密漏洞报告渠道（Security → Report a vulnerability），不要为安全问题开公开 Issue，也不要在 Issue 中粘贴真实凭据、主机地址、会话 ID 或日志。

Please use GitHub private vulnerability reporting (Security → Report a vulnerability). Do not open a public issue for security problems and never paste real credentials, host addresses, session IDs or logs into an issue.

请尽量包含：受影响版本、复现步骤、影响范围、最小化脱敏后的证据，以及你希望的修复方向。

Include the affected version, reproduction steps, impact, minimized redacted evidence and any suggested fix.

## 不在范围内的内容 / Out of scope

- 需要本机已被入侵、管理员权限已丢失或恶意插件已安装才能触发的场景 / Scenarios that require an already-compromised machine, admin access or a malicious plugin
- 社会工程、物理访问或第三方软件（DSH、ToDesk、SSH 服务器、pnpm 等）自身漏洞 / Social engineering, physical access or vulnerabilities in third-party software
- 未按 README 提示配置导致的误操作 / Misuse caused by ignoring README guidance
