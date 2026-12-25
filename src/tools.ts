import { resolve as resolvePath } from 'node:path'

import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'

import type { Config, ServerConfig } from './config'
import { findServer, serverIds } from './config'
import { truncateText } from './command'
import type { ExecOutcome, SshPool } from './ssh'

/** Schema node for one disk row. */
const DiskSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    mount: { type: 'string' },
    totalMB: { type: 'integer' },
    freeMB: { type: 'integer' },
  },
} as const

/** Resolve the server named by a call, or fail with the configured ids. */
function requireServer(config: Config, id: string | undefined): ServerConfig {
  const server = findServer(config, id)
  if (!server) {
    throw new Error(
      id
        ? `Unknown server "${id}". Configured servers: ${serverIds(config)}.`
        : `No server given and no defaultServer configured. Configured servers: ${serverIds(config)}.`,
    )
  }
  return server
}

/** Clamp a model-supplied timeout into the supported window. */
function resolveTimeout(config: Config, requested: number | undefined): number {
  if (requested === undefined) return config.execTimeoutMs
  if (!Number.isFinite(requested) || requested < 1) {
    throw new Error(`timeoutMs must be a positive number, got ${requested}.`)
  }
  return Math.min(Math.max(Math.floor(requested), 1000), 3_600_000)
}

/** Turn a pool outcome into the model-facing text block. */
function renderExec(value: {
  server: string
  exitCode: number | null
  signal?: string
  stdout: string
  stderr: string
  durationMs: number
  timedOut: boolean
  truncated: boolean
}): string {
  const status = value.timedOut
    ? `timed out after ${value.durationMs} ms`
    : value.exitCode !== null
      ? `exit ${value.exitCode}`
      : `terminated${value.signal ? ` by ${value.signal}` : ''}`
  const parts = [`[${value.server}] ${status} in ${value.durationMs} ms`]
  if (value.stdout) parts.push(value.stdout.trimEnd())
  if (value.stderr) parts.push(`[stderr]\n${value.stderr.trimEnd()}`)
  if (value.truncated) parts.push('[output truncated: raise maxOutputBytes to see more]')
  if (value.timedOut) parts.push('[command killed by the local deadline; raise timeoutMs for long tasks]')
  return parts.join('\n')
}

/** Parse the Windows info JSON emitted by the PowerShell probe. */
function parseWindowsInfo(raw: string): Record<string, unknown> | undefined {
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) return undefined
  try {
    return JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>
  } catch {
    return undefined
  }
}

/** Parse the key=value probe emitted by the POSIX shell. */
function parsePosixInfo(raw: string): Record<string, unknown> | undefined {
  const values: Record<string, unknown> = {}
  const disks: Array<{ mount: string; totalMB: number; freeMB: number }> = []
  for (const line of raw.split(/\r?\n/)) {
    const match = /^([A-Z]+)=(.*)$/.exec(line.trim())
    if (!match) continue
    const [, key, value] = match
    if (key === 'DISK') {
      const [mount, totalKb, freeKb] = value.split('|')
      if (mount) disks.push({ mount, totalMB: Math.round(Number(totalKb) / 1024), freeMB: Math.round(Number(freeKb) / 1024) })
      continue
    }
    values[key] = value
  }
  if (!values.HOSTNAME && !values.OSVERSION) return undefined
  return {
    hostname: values.HOSTNAME ?? '',
    osVersion: values.OSVERSION ?? '',
    cpuCores: Number(values.CPUCORES ?? 0) || 0,
    memoryTotalMB: Math.round((Number(values.MEMTOTALKB ?? 0) || 0) / 1024),
    memoryFreeMB: Math.round((Number(values.MEMFREEKB ?? 0) || 0) / 1024),
    uptimeSeconds: Number(values.UPTIMESECS ?? values.UPTIMESECONDS ?? 0) || 0,
    disks,
  }
}

/** Probe script for Windows hosts (PowerShell). */
const WINDOWS_INFO_SCRIPT = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  '$os = Get-CimInstance Win32_OperatingSystem',
  '$cs = Get-CimInstance Win32_ComputerSystem',
  "$disks = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { [pscustomobject]@{ mount=$_.DeviceID; totalMB=[int]([math]::Round($_.Size/1MB)); freeMB=[int]([math]::Round($_.FreeSpace/1MB)) } })",
  '[pscustomobject]@{',
  '  hostname=$env:COMPUTERNAME',
  '  osVersion=("{0} {1}" -f $os.Caption, $os.Version)',
  '  cpuCores=[int]$cs.NumberOfLogicalProcessors',
  '  memoryTotalMB=[int]([math]::Round($cs.TotalPhysicalMemory/1MB))',
  '  memoryFreeMB=[int]([math]::Round($os.FreePhysicalMemory/1KB))',
  '  uptimeSeconds=[int]((Get-Date) - $os.LastBootUpTime).TotalSeconds',
  '  disks=$disks',
  '} | ConvertTo-Json -Depth 5 -Compress',
].join('\n')

/** Probe script for POSIX hosts. */
const POSIX_INFO_SCRIPT = [
  'echo "HOSTNAME=$(hostname 2>/dev/null || uname -n)"',
  'echo "OSVERSION=$(uname -srm 2>/dev/null)"',
  'echo "CPUCORES=$(nproc 2>/dev/null || grep -c ^processor /proc/cpuinfo 2>/dev/null)"',
  "awk -F: '/^MemTotal/{gsub(/ /,\"\",$2); print \"MEMTOTALKB=\" $2}' /proc/meminfo 2>/dev/null",
  "awk -F: '/^MemAvailable/{gsub(/ /,\"\",$2); print \"MEMFREEKB=\" $2}' /proc/meminfo 2>/dev/null",
  'echo "UPTIMESECONDS=$(cut -d. -f1 /proc/uptime 2>/dev/null)"',
  "df -Pk 2>/dev/null | awk 'NR>1 {print \"DISK=\" $6 \"|\" $2 \"|\" $4}'",
].join('\n')

/** Register every `cloud_*` tool on the plugin context. */
export function registerTools(ctx: Context, config: Config, pool: SshPool): void {
  ctx.tools.register(defineTool({
    name: 'cloud_servers',
    description:
      'List the cloud servers this session can operate over SSH. '
      + 'Call this first when you do not know which server ids are configured. '
      + 'Set check=true to open a real SSH connection to each server and report reachability and latency.',
    parameters: {
      server: {
        type: 'string',
        description: 'Only inspect this configured server id. Omit to list every configured server.',
      },
      check: {
        type: 'boolean',
        description: 'Open a real SSH connection and verify reachability (slower). Default false.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          servers: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string' },
                name: { type: 'string' },
                host: { type: 'string' },
                port: { type: 'integer' },
                username: { type: 'string' },
                os: { type: 'string' },
                shell: { type: 'string' },
                auth: { type: 'string' },
                description: { type: 'string' },
                tags: { type: 'array', items: { type: 'string' } },
                status: { type: 'string', enum: ['configured', 'online', 'offline'] },
                latencyMs: { oneOf: [{ type: 'integer' }, { type: 'null' }] },
                error: { type: 'string' },
              },
            },
          },
          defaultServer: { type: 'string' },
        },
      },
      render: (_args, value) => {
        const lines = (value.servers ?? []).map(server => {
          const status = server.status === 'online'
            ? `online (${server.latencyMs ?? 0} ms)`
            : server.status === 'offline'
              ? `offline: ${server.error || 'unreachable'}`
              : 'configured (not checked)'
          const label = server.name ? `${server.id} "${server.name}"` : server.id
          return `- ${label} · ${server.username}@${server.host}:${server.port} · ${server.os}/${server.shell} · ${status}`
        })
        const hint = value.defaultServer ? `\nDefault server: ${value.defaultServer}` : ''
        return [{ type: 'text', text: lines.join('\n') + hint }]
      },
    },
    async execute(args, exec) {
      const targets = args.server ? [requireServer(config, args.server)] : config.servers
      const shouldCheck = args.check === true
      const servers = await Promise.all(targets.map(async server => {
        const base = {
          id: server.id,
          name: server.name ?? '',
          host: server.host,
          port: server.port,
          username: server.username,
          os: server.os,
          shell: server.shell,
          auth: server.auth,
          description: server.description ?? '',
          tags: server.tags,
        }
        if (!shouldCheck) {
          return { ...base, status: 'configured' as const, latencyMs: null, error: '' }
        }
        const started = Date.now()
        try {
          const outcome = await pool.exec(server, 'echo dsh-cloud-server-ok', {
            timeoutMs: 15_000,
            maxOutputBytes: 4096,
            signal: exec.signal,
          })
          const ok = outcome.exitCode === 0 && outcome.stdout.includes('dsh-cloud-server-ok')
          return {
            ...base,
            status: ok ? 'online' as const : 'offline' as const,
            latencyMs: Date.now() - started,
            error: ok ? '' : `exit ${outcome.exitCode ?? 'unknown'}: ${truncateText(outcome.stderr, 400).text}`,
          }
        } catch (err) {
          return {
            ...base,
            status: 'offline' as const,
            latencyMs: Date.now() - started,
            error: err instanceof Error ? err.message : String(err),
          }
        }
      }))
      return { servers, defaultServer: config.defaultServer ?? '' }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'cloud_exec',
    description:
      'Run one command on a configured cloud server over SSH and return stdout, stderr and the exit code. '
      + 'Windows servers default to PowerShell (the command is wrapped safely and executed with -EncodedCommand); '
      + 'Linux servers default to bash. Use cwd to change directory, timeoutMs for long-running work. '
      + 'This is a real remote shell: destructive commands ask the user for approval before they run.',
    parameters: {
      server: {
        type: 'string',
        description: 'Configured server id. Omit to use the plugin defaultServer.',
      },
      command: {
        type: 'string',
        required: true,
        description: 'Command text. On Windows it runs as a PowerShell script (multi-line allowed); on Linux as a bash script.',
      },
      cwd: {
        type: 'string',
        description: 'Absolute working directory on the remote host. Omit to keep the login directory.',
      },
      timeoutMs: {
        type: 'integer',
        description: 'Local deadline in milliseconds. Defaults to the plugin execTimeoutMs (120000).',
      },
      shell: {
        type: 'string',
        enum: ['auto', 'powershell', 'cmd', 'bash'],
        description: 'Override the interpreter for this call. Defaults to the server configuration.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          server: { type: 'string' },
          exitCode: { oneOf: [{ type: 'integer' }, { type: 'null' }] },
          signal: { type: 'string' },
          stdout: { type: 'string' },
          stderr: { type: 'string' },
          durationMs: { type: 'integer' },
          timedOut: { type: 'boolean' },
          truncated: { type: 'boolean' },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: renderExec({
          server: value.server ?? '',
          exitCode: value.exitCode ?? null,
          signal: value.signal,
          stdout: value.stdout ?? '',
          stderr: value.stderr ?? '',
          durationMs: value.durationMs ?? 0,
          timedOut: value.timedOut === true,
          truncated: value.truncated === true,
        }),
      }],
      presentationMeta: (_args, value) => ({
        server: value.server ?? '',
        exitCode: value.exitCode ?? null,
        output: [value.stdout ?? '', value.stderr ?? ''].filter(part => part.length > 0).join('\n'),
        timedOut: value.timedOut === true,
      }),
    },
    presentCall: args => ({
      card: 'terminal',
      title: args.command,
      description: `Run on ${args.server ?? 'the default server'}`,
      cwd: args.cwd,
    }),
    presentResult: (args, result) => {
      const meta = result.meta as
        | { server?: string; exitCode?: number | null; output?: string; timedOut?: boolean }
        | undefined
      if (!meta) return { card: 'generic' }
      return {
        card: 'terminal',
        title: `${meta.server ?? args.server ?? 'server'}: ${args.command}`,
        output: meta.output ?? '',
        exitCode: typeof meta.exitCode === 'number' ? meta.exitCode : undefined,
      }
    },
    async execute(args, exec) {
      const base = requireServer(config, args.server)
      // A per-call interpreter override rides on a copy so the pool still keys
      // the connection by the configured server id.
      const server = args.shell && args.shell !== 'auto' ? { ...base, shell: args.shell } : base
      const outcome: ExecOutcome = await pool.exec(server, args.command, {
        cwd: args.cwd,
        timeoutMs: resolveTimeout(config, args.timeoutMs),
        maxOutputBytes: config.maxOutputBytes,
        signal: exec.signal,
      })
      return {
        server: base.id,
        exitCode: outcome.exitCode,
        signal: outcome.signal ?? '',
        stdout: outcome.stdout,
        stderr: outcome.stderr,
        durationMs: Math.round(outcome.durationMs),
        timedOut: outcome.timedOut,
        truncated: outcome.truncated,
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'cloud_upload',
    description:
      'Upload a local file to a configured cloud server over SFTP. '
      + 'The remote path uses the server native syntax (e.g. C:/Users/Administrator/app.zip on Windows, /opt/app.zip on Linux).',
    parameters: {
      server: { type: 'string', description: 'Configured server id. Omit to use the defaultServer.' },
      localPath: { type: 'string', required: true, description: 'Local file path on the machine running DSH.' },
      remotePath: { type: 'string', required: true, description: 'Destination path on the remote server.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          server: { type: 'string' },
          localPath: { type: 'string' },
          remotePath: { type: 'string' },
          bytes: { type: 'integer' },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Uploaded ${value.bytes} bytes to ${value.server}:${value.remotePath} (from ${value.localPath})`,
      }],
    },
    async execute(args, exec) {
      const server = requireServer(config, args.server)
      const localPath = resolvePath(args.localPath)
      const bytes = await pool.upload(server, localPath, args.remotePath, exec.signal)
      return { server: server.id, localPath, remotePath: args.remotePath, bytes }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'cloud_download',
    description:
      'Download a file from a configured cloud server to the local machine over SFTP.',
    parameters: {
      server: { type: 'string', description: 'Configured server id. Omit to use the defaultServer.' },
      remotePath: { type: 'string', required: true, description: 'Source path on the remote server.' },
      localPath: { type: 'string', required: true, description: 'Destination path on the machine running DSH.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          server: { type: 'string' },
          remotePath: { type: 'string' },
          localPath: { type: 'string' },
          bytes: { type: 'integer' },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Downloaded ${value.bytes} bytes from ${value.server}:${value.remotePath} to ${value.localPath}`,
      }],
    },
    async execute(args, exec) {
      const server = requireServer(config, args.server)
      const localPath = resolvePath(args.localPath)
      const bytes = await pool.download(server, args.remotePath, localPath, exec.signal)
      return { server: server.id, remotePath: args.remotePath, localPath, bytes }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'cloud_write',
    description:
      'Write UTF-8 text to a file on a configured cloud server over SFTP, without creating a local temp file. '
      + 'Useful for writing scripts, config files or service definitions directly on the server.',
    parameters: {
      server: { type: 'string', description: 'Configured server id. Omit to use the defaultServer.' },
      remotePath: { type: 'string', required: true, description: 'Destination file path on the remote server.' },
      content: { type: 'string', required: true, description: 'Exact UTF-8 text to write.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          server: { type: 'string' },
          remotePath: { type: 'string' },
          bytes: { type: 'integer' },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Wrote ${value.bytes} bytes to ${value.server}:${value.remotePath}`,
      }],
    },
    async execute(args, exec) {
      const server = requireServer(config, args.server)
      const bytes = await pool.writeText(server, args.remotePath, args.content, exec.signal)
      return { server: server.id, remotePath: args.remotePath, bytes }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'cloud_info',
    description:
      'Collect a system summary from a configured cloud server: hostname, OS version, CPU cores, memory, uptime and disk usage. '
      + 'Runs a read-only probe (PowerShell on Windows, coreutils on Linux) and returns structured fields plus the raw probe output.',
    parameters: {
      server: { type: 'string', description: 'Configured server id. Omit to use the defaultServer.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          server: { type: 'string' },
          os: { type: 'string' },
          hostname: { type: 'string' },
          osVersion: { type: 'string' },
          cpuCores: { type: 'integer' },
          memoryTotalMB: { type: 'integer' },
          memoryFreeMB: { type: 'integer' },
          uptimeSeconds: { type: 'integer' },
          disks: { type: 'array', items: DiskSchema },
          raw: { type: 'string' },
        },
      },
      render: (_args, value) => {
        const disks = (value.disks ?? [])
          .map(disk => `${disk.mount} ${disk.freeMB}/${disk.totalMB} MB free`)
          .join(', ')
        return [{
          type: 'text',
          text: [
            `[${value.server ?? ''}] ${value.hostname ?? ''} · ${value.osVersion ?? ''}`,
            `CPU ${value.cpuCores ?? 0} cores · memory ${value.memoryFreeMB ?? 0}/${value.memoryTotalMB ?? 0} MB free · uptime ${Math.round((value.uptimeSeconds ?? 0) / 3600)} h`,
            disks ? `Disks: ${disks}` : 'Disks: (none reported)',
          ].join('\n'),
        }]
      },
    },
    async execute(args, exec) {
      const server = requireServer(config, args.server)
      const isWindows = server.os === 'windows'
      const outcome = await pool.exec(server, isWindows ? WINDOWS_INFO_SCRIPT : POSIX_INFO_SCRIPT, {
        timeoutMs: 30_000,
        maxOutputBytes: 32_768,
        signal: exec.signal,
      })
      const parsed = isWindows ? parseWindowsInfo(outcome.stdout) : parsePosixInfo(outcome.stdout)
      const text = (value: unknown): string => (typeof value === 'string' ? value : '')
      const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 0)
      const disks = Array.isArray(parsed?.disks)
        ? (parsed.disks as Array<Record<string, unknown>>).map(disk => ({
            mount: text(disk.mount),
            totalMB: num(disk.totalMB),
            freeMB: num(disk.freeMB),
          }))
        : []
      return {
        server: server.id,
        os: server.os,
        hostname: text(parsed?.hostname),
        osVersion: text(parsed?.osVersion),
        cpuCores: num(parsed?.cpuCores),
        memoryTotalMB: num(parsed?.memoryTotalMB),
        memoryFreeMB: num(parsed?.memoryFreeMB),
        uptimeSeconds: num(parsed?.uptimeSeconds),
        disks,
        raw: truncateText(
          parsed ? outcome.stdout : `${outcome.stdout}${outcome.stderr ? `\n[stderr]\n${outcome.stderr}` : ''}`,
          4096,
        ).text,
      }
    },
  }))
}
