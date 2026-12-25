# 常见问题 · FAQ

## 简体中文

**Q：为什么连接成功但命令输出是乱码？**
A：Windows 远端建议保持默认 `os: windows` / `shell: auto`，插件会用 PowerShell `-EncodedCommand` 并强制 UTF-8 控制台；自定义 `shell: cmd` 时请自行执行 `chcp 65001`。

**Q：PowerShell 错误信息里出现 `#< CLIXML` 是什么？**
A：PowerShell 在 SSH 管道下会把错误流序列化为 CLIXML，插件会自动还原为可读文本；无需手动处理。

**Q：危险命令被拒绝了怎么办？**
A：命中审批清单时插件返回 `ask`；若当前会话没有审批服务会直接拒绝。请在可审批的会话中执行，或把命令拆分为更小、更明确的非破坏性步骤。

**Q：如何配置多台服务器？**
A：在 `servers` 数组添加多项，用 `id` 区分，并设置 `defaultServer`。建议把真实配置写进本机 profile 的 `cordis.patch.yml`，不要提交到公开仓库。

**Q：私钥认证怎么配？**
A：设置 `auth: key` 与 `privateKeyPath`（绝对路径），有口令时设置 `passphrase`；也可以使用 `auth: agent` 复用 `SSH_AUTH_SOCK` / Pageant。

**Q：支持 Linux 远端吗？**
A：支持，设置 `os: linux`，默认走 bash base64 包装；Windows 远端支持 Windows Server OpenSSH 与 PowerShell。

## English

**Q: Why is command output garbled?**
A: Keep the defaults `os: windows` and `shell: auto` on Windows remotes — the plugin uses PowerShell `-EncodedCommand` and forces a UTF-8 console. With a custom `shell: cmd`, run `chcp 65001` yourself.

**Q: What is `#< CLIXML` in PowerShell errors?**
A: PowerShell serializes its error stream as CLIXML over SSH pipes; the plugin unwraps it back to readable text automatically.

**Q: What if a destructive command is rejected?**
A: It is returned as `ask` from the approval gate and denied when no approval service is available. Run it in a session that supports approval, or split it into smaller, explicit non-destructive steps.

**Q: How do I configure multiple servers?**
A: Add entries to the `servers` array with unique `id` values and set `defaultServer`. Keep real configuration in your local profile `cordis.patch.yml`, never in a public repository.

**Q: How does private-key authentication work?**
A: Set `auth: key` and an absolute `privateKeyPath`, plus `passphrase` when the key is encrypted; `auth: agent` reuses `SSH_AUTH_SOCK` / Pageant.

**Q: Are Linux remotes supported?**
A: Yes — set `os: linux` to use the bash base64 wrapper; Windows remotes use Windows Server OpenSSH with PowerShell.
