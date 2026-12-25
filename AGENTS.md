# AGENTS.md — 面向 AI 编程代理的仓库约定 / Repository Guide for AI Coding Agents

## 项目定位 / What this repository is

**云服务器直控（Cloud Server）** v0.1.0。让 DeepSeek Harness（DSH）通过 SSH 直接操作云服务器：执行命令、SFTP 上传下载、远端写文件与主机信息探测，危险命令执行前必须经过人工审批。

Let DeepSeek Harness (DSH) operate cloud servers directly over SSH: run commands, transfer files over SFTP, write remote files and inspect hosts, with a human approval gate before destructive commands.

## 目录导航 / Repository map

- `README.md` — 中英双语总览、安装、快速开始、安全与验证（唯一权威入口）。
- `docs/ARCHITECTURE.md` — 架构、数据流与设计边界。
- `docs/TESTING.md` — 测试矩阵与发布前实际验证记录。
- `docs/FAQ.md` — 常见问题与排障。
- `CHANGELOG.md` / `CONTRIBUTING.md` / `SECURITY.md` — 变更、贡献与安全约定。
- 其余源码、脚本与配置按项目实际结构保留；README 的「目录结构 / Repository Layout」有完整说明。

## 必须遵守 / Hard rules

1. **禁止泄露敏感信息**：不写入真实密码、私钥、令牌、公网主机地址、个人用户名路径、个人会话日志或备份数据。
2. **中英文同步**：README、CHANGELOG、docs 的中英文内容必须一一对应；不要只改一边。
3. **先读再改**：修改前先看 `docs/ARCHITECTURE.md`、`PROTOCOL.md`、`docs/DETAIL.md` 等对应文档；不要破坏已声明的兼容性。
4. **测试与验证**：改动后运行 [docs/TESTING.md](docs/TESTING.md) 中对应的命令；Windows PowerShell 脚本保持 Windows PowerShell 5.1 兼容（ASCII-only 的脚本保持 ASCII）。
5. **不改变安全边界**：不要移除审批门禁、审计、备份/回滚、UAC 约束或本地化脚本的 `--dry-run` / `--restore` 能力。
6. **README 模板**：保持顶部 180×180 图标、6 枚同色序徽章、`## 简体中文` / `## English` 双段与 16 个三级标题顺序不变；README 图片使用 jsDelivr 绝对地址。

## 常用命令 / Common commands

```bash
pnpm install
pnpm run typecheck
pnpm test
pnpm run build
```

## 提交前检查 / Before committing

- `git diff --check` 无空白错误 / no whitespace errors
- 无敏感信息扫描命中 / no secret-scan hits
- 相关测试/校验通过且结果写入 PR 说明 / relevant checks pass and are recorded in the PR
