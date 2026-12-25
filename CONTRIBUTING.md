# Contributing · 贡献指南

感谢你愿意改进 **云服务器直控（Cloud Server）**。 / Thank you for improving **Cloud Server**.

## 中文

1. 提交前请先阅读 [AGENTS.md](AGENTS.md) 与 [SECURITY.md](SECURITY.md)，并搜索现有 Issue，避免重复。
2. 每个 Pull Request 只解决一个明确问题，说明动机、改动范围、验证方式与兼容性影响。
3. **中英文档必须同步更新**：README、`docs/`、CHANGELOG 的中英文内容保持对应。
4. 不得提交真实密码、私钥、令牌、公网主机地址、个人用户名路径、会话日志或备份数据；示例统一使用 `203.0.113.10`、`example.com`、`change-me` 等占位值。
5. 行为变更请补充或更新测试，并在 PR 中附上实际运行的命令与结果；涉及 Windows PowerShell 的脚本请保持 Windows PowerShell 5.1 兼容。
6. 提交信息使用简洁的英文祈使句（如 `fix: ...`、`docs: ...`、`feat: ...`），一次提交只做一件事。

## English

1. Read [AGENTS.md](AGENTS.md) and [SECURITY.md](SECURITY.md) first and search existing issues before opening a new one.
2. Keep each Pull Request focused on one problem and describe motivation, scope, verification and compatibility impact.
3. **Keep Chinese and English docs in sync** across README, `docs/` and CHANGELOG.
4. Never commit real passwords, private keys, tokens, public host addresses, personal home-directory paths, session logs or backups. Use placeholders such as `203.0.113.10`, `example.com` and `change-me`.
5. Add or update tests for behavior changes and include the commands and results you actually ran. Windows PowerShell scripts must stay compatible with Windows PowerShell 5.1.
6. Use concise imperative commit messages (`fix: ...`, `docs: ...`, `feat: ...`) and keep one logical change per commit.

## 开发与测试 / Development & Testing

See the README section “开发与测试 / Development & Testing” and [docs/TESTING.md](docs/TESTING.md) for the exact commands used by this repository.
