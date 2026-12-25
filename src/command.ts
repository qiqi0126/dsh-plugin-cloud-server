import { Buffer } from 'node:buffer'

import type { RemoteOs, RemoteShell, ServerConfig } from './config'
import { resolveShell } from './config'

/** One remote command request, already normalized by the tool layer. */
export interface CommandRequest {
  /** Command text supplied by the model. */
  command: string
  /** Optional working directory on the remote host. */
  cwd?: string
  /** Server whose wrapper and OS apply. */
  server: Pick<ServerConfig, 'os' | 'shell'>
}

/** Shell text plus the resolved interpreter, so callers can explain what ran. */
export interface BuiltCommand {
  shell: Exclude<RemoteShell, 'auto'>
  /** The exact single-line command handed to the SSH exec channel. */
  wire: string
  /** Interpreter-level script the wire command runs (for logs/diagnostics). */
  script: string
}

const POWERSHELL_HEADER = [
  "$ErrorActionPreference = 'Continue'",
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  '$OutputEncoding = [System.Text.Encoding]::UTF8',
  "$ProgressPreference = 'SilentlyContinue'",
].join('\n')

/** Quote one string for PowerShell single-quoted literal syntax. */
export function quotePowerShell(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

/** Quote one string for POSIX shell single-quoted literal syntax. */
export function quotePosix(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`
}

/**
 * Wrap a user command into a PowerShell script that sets a UTF-8 console,
 * optionally changes directory, runs the command, and propagates its exit code.
 * The script is later sent through `-EncodedCommand`, so quoting is irrelevant.
 */
export function buildPowerShellScript(command: string, cwd?: string): string {
  const lines = [POWERSHELL_HEADER]
  if (cwd) lines.push(`Set-Location -LiteralPath ${quotePowerShell(cwd)}`)
  lines.push(command)
  // Preserve the native command's exit status; cmdlets fall back to `$?`.
  lines.push('if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }')
  lines.push('if (-not $?) { exit 1 }')
  lines.push('exit 0')
  return lines.join('\n')
}

/** Build the single-line SSH command that runs a PowerShell script. */
export function buildPowerShellCommand(command: string, cwd?: string): BuiltCommand {
  const script = buildPowerShellScript(command, cwd)
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  return {
    shell: 'powershell',
    script,
    wire: `powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encoded}`,
  }
}

/** Build the single-line SSH command that runs a cmd.exe batch line. */
export function buildCmdCommand(command: string, cwd?: string): BuiltCommand {
  const body = cwd ? `cd /d "${cwd}" && ${command}` : command
  return {
    shell: 'cmd',
    script: body,
    wire: `cmd.exe /d /s /c "${body.replace(/"/g, '\\"')}"`,
  }
}

/**
 * Build the single-line SSH command that runs a POSIX shell script.
 *
 * The script travels base64-encoded so newlines and quotes survive every layer
 * of shell and SSH parsing; the remote login shell only ever sees an ASCII
 * pipeline. `bash` exits with the script's last status, which the exec channel
 * reports back as the call's exit code.
 */
export function buildBashCommand(command: string, cwd?: string): BuiltCommand {
  const script = `${cwd ? `cd -- ${quotePosix(cwd)} || exit 1\n` : ''}${command}\nexit $?\n`
  const encoded = Buffer.from(script, 'utf8').toString('base64')
  return {
    shell: 'bash',
    script,
    wire: `echo ${encoded} | base64 -d | bash`,
  }
}

/** Build the wrapper that runs one model command on one configured server. */
export function buildCommand(request: CommandRequest): BuiltCommand {
  const shell = resolveShell(request.server)
  switch (shell) {
    case 'powershell':
      return buildPowerShellCommand(request.command, request.cwd)
    case 'cmd':
      return buildCmdCommand(request.command, request.cwd)
    case 'bash':
      return buildBashCommand(request.command, request.cwd)
  }
}

interface DestructivePattern {
  /** Stable label used in the approval prompt. */
  label: string
  /** Case-insensitive matcher over the raw command text. */
  pattern: RegExp
}

/** Patterns that warrant a human decision before touching a live server. */
const DESTRUCTIVE_PATTERNS: DestructivePattern[] = [
  { label: 'disk-format', pattern: /\bformat(?:\.com)?\s+[a-z]:/i },
  { label: 'diskpart', pattern: /\bdiskpart\b/i },
  { label: 'recursive-delete', pattern: /\bremove-item\b[^\n]*-(?:recurse|force)/i },
  { label: 'recursive-delete', pattern: /\b(?:rd|rmdir|del)\b[^\n]*\/s/i },
  { label: 'rm-recursive', pattern: /\brm\s+(?:-[a-z]*[rf][a-z]*\s+)+(?:\/|\*|~|\$HOME)/i },
  { label: 'rm-recursive', pattern: /\brm\s+-[rf]{1,2}\b/i },
  { label: 'mkfs', pattern: /\bmkfs(?:\.[a-z0-9]+)?\b/i },
  { label: 'raw-disk-write', pattern: /\bdd\b[^\n]*\bof=\/dev\//i },
  { label: 'shutdown', pattern: /\b(?:shutdown|reboot|poweroff|halt)\b/i },
  { label: 'shutdown', pattern: /\b(?:stop-computer|restart-computer)\b/i },
  { label: 'boot-config', pattern: /\bbcdedit\b/i },
  { label: 'registry-delete', pattern: /\breg(?:\.exe)?\s+delete\b/i },
  { label: 'ownership', pattern: /\b(?:takeown|icacls)\b/i },
  { label: 'account-delete', pattern: /\bnet\s+user\b[^\n]*\/delete/i },
  { label: 'account-delete', pattern: /\b(?:userdel|groupdel)\b/i },
  { label: 'firewall', pattern: /\b(?:netsh\s+advfirewall|disable-netfirewallrule|set-netfirewallprofile)\b/i },
  { label: 'service-control', pattern: /\b(?:stop-service|restart-service|sc(?:\.exe)?\s+stop|systemctl\s+(?:stop|disable))\b/i },
  { label: 'execution-policy', pattern: /\bset-executionpolicy\b/i },
  { label: 'remote-script', pattern: /\|\s*(?:ba|z|k)?sh\b/i },
]

/**
 * Return the first destructive-pattern label matched by `command`, or null.
 * Detection is advisory: a match turns into an approval prompt, never a deny.
 */
export function findDestructive(command: string): string | null {
  for (const { label, pattern } of DESTRUCTIVE_PATTERNS) {
    if (pattern.test(command)) return label
  }
  return null
}

const utf8Fatal = new TextDecoder('utf-8', { fatal: true })

/**
 * Decode the CLIXML envelope PowerShell writes to a non-console stderr.
 *
 * `powershell.exe -EncodedCommand` serializes its error stream as CLIXML when
 * stderr is a pipe (the normal SSH case), so a failing command arrives as
 * `#< CLIXML <Objs ...>` instead of readable text. Rebuilding the `<S S="Error">`
 * payloads keeps the model-facing stderr useful; anything else passes through
 * untouched.
 */
export function decodePowerShellStream(text: string): string {
  if (!text.trimStart().startsWith('#< CLIXML')) return text
  const chunks: string[] = []
  const pattern = /<S S="(?:Error|Warning)">([\s\S]*?)<\/S>/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) chunks.push(decodeClixmlText(match[1]))
  if (chunks.length === 0) return text
  return chunks.join('')
}

/** Undo CLIXML character escapes and XML entities in one error payload. */
function decodeClixmlText(value: string): string {
  return value
    .replace(/_x([0-9A-Fa-f]{4})_/g, (_whole, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/**
 * Decode a remote byte stream. Windows hosts frequently mix UTF-8 (PowerShell
 * output) with legacy code-page bytes (native tools); a strict UTF-8 attempt
 * followed by a GBK fallback keeps both readable.
 */
export function decodeBytes(bytes: Uint8Array): string {
  try {
    return utf8Fatal.decode(bytes)
  } catch {
    try {
      return new TextDecoder('gbk').decode(bytes)
    } catch {
      return new TextDecoder('utf-8').decode(bytes)
    }
  }
}

/** Elided-output marker inserted between the kept head and tail. */
export function truncationMarker(droppedBytes: number): string {
  return `\n... [${droppedBytes} bytes elided] ...\n`
}

/**
 * Cap a text stream at `maxBytes` while keeping both ends readable: the head is
 * usually the command banner, the tail usually the error. The marker reports
 * exactly how many bytes were dropped.
 */
export function truncateText(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const total = Buffer.byteLength(text)
  if (total <= maxBytes) return { text, truncated: false }
  const headBytes = Math.floor(maxBytes * 0.6)
  const tailBytes = maxBytes - headBytes
  const buffer = Buffer.from(text, 'utf8')
  const head = buffer.subarray(0, headBytes).toString('utf8')
  const tail = buffer.subarray(buffer.length - tailBytes).toString('utf8')
  return {
    text: `${head}${truncationMarker(total - maxBytes)}${tail}`,
    truncated: true,
  }
}

/** Resolve `os`/`shell` to the interpreter name used in diagnostics. */
export function describeInterpreter(server: Pick<ServerConfig, 'os' | 'shell'>): string {
  const shell = resolveShell(server)
  return shell
}

/** Re-exported helper so callers can normalize an explicit OS value. */
export function normalizeOs(value: string): RemoteOs {
  return value === 'linux' ? 'linux' : 'windows'
}
