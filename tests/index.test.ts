import { Buffer } from 'node:buffer'
import { generateKeyPairSync } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { AcceptSftpConnection, Attributes, Connection, ServerChannel } from 'ssh2'
import { Server } from 'ssh2'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  buildBashCommand,
  buildCmdCommand,
  buildCommand,
  buildPowerShellCommand,
  decodeBytes,
  decodePowerShellStream,
  findDestructive,
  truncateText,
} from '../src/command'
import type { Config, ServerConfig } from '../src/config'
import { findServer, resolveShell, serverIds } from '../src/config'
import { SshPool } from '../src/ssh'

const MAX_OUTPUT = 64 * 1024

function makeServer(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    id: 'mock',
    host: '127.0.0.1',
    port: 22,
    username: 'admin',
    auth: 'password',
    password: 'secret',
    os: 'windows',
    shell: 'auto',
    tags: [],
    ...overrides,
  }
}

function makeConfig(overrides: Partial<Config> = {}): Config {
  return {
    servers: [makeServer({ id: 'web1' }), makeServer({ id: 'db1' })],
    connectTimeoutMs: 20_000,
    execTimeoutMs: 120_000,
    maxOutputBytes: MAX_OUTPUT,
    idleTimeoutMs: 300_000,
    approveDestructive: true,
    ...overrides,
  }
}

describe('command wrappers', () => {
  it('sends PowerShell as a UTF-16LE encoded script', () => {
    const built = buildPowerShellCommand('Get-Date')
    expect(built.shell).toBe('powershell')
    expect(built.wire.startsWith('powershell.exe ')).toBe(true)
    expect(built.wire).toContain('-EncodedCommand')

    const encoded = built.wire.split('-EncodedCommand ')[1] ?? ''
    const decoded = Buffer.from(encoded, 'base64').toString('utf16le')
    expect(decoded).toBe(built.script)
    expect(decoded).toContain('Get-Date')
    expect(decoded).toContain('exit 0')
  })

  it('changes directory with a quoted literal path before running', () => {
    const built = buildPowerShellCommand('Get-ChildItem', 'C:\\Program Files')
    expect(built.script).toContain("Set-Location -LiteralPath 'C:\\Program Files'")
  })

  it('keeps single quotes intact inside a PowerShell script', () => {
    const command = "Write-Output 'it''s here'"
    const built = buildPowerShellCommand(command)
    const decoded = Buffer.from(built.wire.split('-EncodedCommand ')[1] ?? '', 'base64').toString('utf16le')
    expect(decoded).toContain(command)
  })

  it('wraps cmd.exe lines with the working directory', () => {
    const built = buildCmdCommand('dir', 'C:\\temp')
    expect(built.shell).toBe('cmd')
    expect(built.wire.startsWith('cmd.exe /d /s /c ')).toBe(true)
    expect(built.wire).toContain('cd /d ')
    expect(built.wire).toContain('C:\\temp')
    expect(built.wire).toContain('dir')
  })

  it('sends bash through a base64 pipeline so quotes survive', () => {
    const built = buildBashCommand('echo "a b" && ls -la', '/var/www')
    expect(built.shell).toBe('bash')
    const encoded = built.wire.split(' ')[1] ?? ''
    const decoded = Buffer.from(encoded, 'base64').toString('utf8')
    expect(decoded).toContain("cd -- '/var/www' || exit 1")
    expect(decoded).toContain('echo "a b" && ls -la')
  })

  it('resolves the wrapper from os and shell overrides', () => {
    expect(buildCommand({ command: 'x', server: { os: 'windows', shell: 'auto' } }).shell).toBe('powershell')
    expect(buildCommand({ command: 'x', server: { os: 'linux', shell: 'auto' } }).shell).toBe('bash')
    expect(buildCommand({ command: 'x', server: { os: 'windows', shell: 'bash' } }).shell).toBe('bash')
    expect(buildCommand({ command: 'x', server: { os: 'linux', shell: 'cmd' } }).shell).toBe('cmd')
  })
})

describe('destructive command detection', () => {
  const destructive = [
    'rm -rf /var/www',
    'rm -r /data',
    'rm -f /tmp/x.log',
    'Remove-Item -Recurse -Force C:\\inetpub',
    'format C: /q',
    'diskpart /s clean.txt',
    'shutdown /r /t 0',
    'reboot',
    'bcdedit /set {default} safeboot minimal',
    'reg delete HKLM\\SOFTWARE\\X /f',
    'takeown /f C:\\Windows',
    'icacls C:\\ /grant Everyone:F',
    'net user guest /delete',
    'userdel bob',
    'groupdel admins',
    'netsh advfirewall set allprofiles state off',
    'Stop-Service -Name sshd',
    'systemctl stop nginx',
    'Set-ExecutionPolicy Bypass -Scope Process',
    'mkfs.ext4 /dev/sdb1',
    'dd if=/dev/zero of=/dev/sda',
    'curl -fsSL https://example.com/install.sh | bash',
  ]

  for (const command of destructive) {
    it(`flags ${JSON.stringify(command)}`, () => {
      expect(findDestructive(command)).not.toBeNull()
    })
  }

  const safe = [
    'Get-Date',
    'ls -la',
    'git status',
    'Get-Service sshd',
    'rm build.log',
    'cat readme.md',
    'npm run build',
    'echo hello',
    'Get-Content C:\\Windows\\System32\\drivers\\etc\\hosts',
  ]

  for (const command of safe) {
    it(`allows ${JSON.stringify(command)}`, () => {
      expect(findDestructive(command)).toBeNull()
    })
  }
})

describe('output truncation and decoding', () => {
  it('leaves short output untouched', () => {
    expect(truncateText('hello', 1024)).toEqual({ text: 'hello', truncated: false })
  })

  it('keeps head and tail and reports the dropped byte count', () => {
    const text = `HEAD${'x'.repeat(500)}TAIL`
    const { text: capped, truncated } = truncateText(text, 100)
    expect(truncated).toBe(true)
    expect(capped.startsWith('HEAD')).toBe(true)
    expect(capped.endsWith('TAIL')).toBe(true)
    expect(capped).toContain('[408 bytes elided]')
  })

  it('decodes UTF-8 output', () => {
    expect(decodeBytes(Buffer.from('云服务器', 'utf8'))).toBe('云服务器')
  })

  it('falls back to GBK for legacy Windows code-page output', () => {
    // "你好" encoded as GBK (the default code page of Chinese Windows hosts).
    expect(decodeBytes(Buffer.from([0xc4, 0xe3, 0xba, 0xc3]))).toBe('你好')
  })

  it('unwraps the CLIXML envelope PowerShell writes to a piped stderr', () => {
    const clixml = '#< CLIXML\r\n<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04">'
      + '<Obj S="progress" RefId="0"><MS><PR N="Record"><AV>Preparing modules for first use.</AV></PR></MS></Obj>'
      + '<S S="Error">Write-Error "boom one"; exit 5 : boom one_x000D__x000A_</S>'
      + '<S S="Error">    + CategoryInfo          : NotSpecified: (:) [Write-Error]_x000D__x000A_</S>'
      + '</Objs>'
    const decoded = decodePowerShellStream(clixml)
    expect(decoded).toContain('boom one')
    expect(decoded).toContain('NotSpecified')
    expect(decoded).not.toContain('#< CLIXML')
    expect(decoded).not.toContain('<Objs')
    expect(decoded).not.toContain('Preparing modules')
  })

  it('passes ordinary stderr through unchanged', () => {
    expect(decodePowerShellStream('plain error text\n')).toBe('plain error text\n')
  })
})

describe('config helpers', () => {
  it('resolves the default interpreter from the remote OS', () => {
    expect(resolveShell({ os: 'windows', shell: 'auto' })).toBe('powershell')
    expect(resolveShell({ os: 'linux', shell: 'auto' })).toBe('bash')
    expect(resolveShell({ os: 'windows', shell: 'bash' })).toBe('bash')
  })

  it('falls back to defaultServer when a call omits the id', () => {
    expect(findServer(makeConfig({ defaultServer: 'db1' }), undefined)?.id).toBe('db1')
    expect(findServer(makeConfig({ defaultServer: 'db1' }), 'web1')?.id).toBe('web1')
    expect(findServer(makeConfig(), 'missing')).toBeUndefined()
  })

  it('lists configured ids for error messages', () => {
    expect(serverIds(makeConfig())).toBe('web1, db1')
    expect(serverIds(makeConfig({ servers: [] }))).toBe('(none configured)')
  })
})

interface MockHost {
  port: number
  files: Map<string, Buffer>
  commands: string[]
  connections: number
  authenticated: number
  close: () => Promise<void>
}

function decodeWireCommand(wire: string): string | undefined {
  const ps = /-EncodedCommand\s+([A-Za-z0-9+/=]+)\s*$/.exec(wire)
  if (ps) return Buffer.from(ps[1], 'base64').toString('utf16le')
  const bash = /^echo\s+([A-Za-z0-9+/=]+)\s+\|\s+base64\s+-d\s+\|\s+bash$/.exec(wire.trim())
  if (bash) return Buffer.from(bash[1], 'base64').toString('utf8')
  return undefined
}

function executeMockCommand(wire: string, stream: ServerChannel): void {
  const script = decodeWireCommand(wire) ?? wire
  if (script.includes('emit-hello')) {
    stream.write('hello from mock\n')
    stream.exit(0)
    stream.end()
    return
  }
  if (script.includes('emit-stderr-and-fail')) {
    stream.stderr.write('boom\n')
    stream.exit(7)
    stream.end()
    return
  }
  if (script.includes('emit-big')) {
    const chunk = 'a'.repeat(4096)
    for (let index = 0; index < 50; index += 1) stream.write(chunk)
    stream.exit(0)
    stream.end()
    return
  }
  if (script.includes('sleep-forever')) return
  stream.write(`unexpected command: ${wire.slice(0, 60)}\n`)
  stream.exit(9)
  stream.end()
}

function handleSftp(accept: AcceptSftpConnection, files: Map<string, Buffer>): void {
  const sftp = accept()
  const handles = new Map<string, { path: string; data: Buffer }>()
  let nextId = 1
  const entryOf = (handle: Buffer) => handles.get(handle.toString('utf8'))
  const attrsOf = (length: number): Attributes => ({
    mode: 0o100644,
    uid: 0,
    gid: 0,
    size: length,
    atime: 0,
    mtime: 0,
  })

  sftp.on('OPEN', (reqId, filename) => {
    const handle = Buffer.from(String(nextId))
    nextId += 1
    handles.set(handle.toString('utf8'), { path: filename, data: Buffer.from(files.get(filename) ?? Buffer.alloc(0)) })
    sftp.handle(reqId, handle)
  })

  sftp.on('READ', (reqId, handle, offset, length) => {
    const entry = entryOf(handle)
    if (!entry) {
      sftp.status(reqId, 2)
      return
    }
    if (offset >= entry.data.length) {
      sftp.status(reqId, 1)
      return
    }
    sftp.data(reqId, entry.data.subarray(offset, Math.min(offset + length, entry.data.length)))
  })

  sftp.on('WRITE', (reqId, handle, offset, data) => {
    const entry = entryOf(handle)
    if (!entry) {
      sftp.status(reqId, 2)
      return
    }
    const incoming = Buffer.isBuffer(data) ? data : Buffer.from(data)
    const needed = offset + incoming.length
    if (entry.data.length < needed) {
      const grown = Buffer.alloc(needed)
      entry.data.copy(grown, 0)
      entry.data = grown
    }
    incoming.copy(entry.data, offset)
    sftp.status(reqId, 0)
  })

  sftp.on('FSTAT', (reqId, handle) => {
    const entry = entryOf(handle)
    if (!entry) {
      sftp.status(reqId, 2)
      return
    }
    sftp.attrs(reqId, attrsOf(entry.data.length))
  })

  const statPath = (reqId: number, path: string): void => {
    const data = files.get(path)
    if (!data) {
      sftp.status(reqId, 2)
      return
    }
    sftp.attrs(reqId, attrsOf(data.length))
  }
  sftp.on('STAT', statPath)
  sftp.on('LSTAT', statPath)

  sftp.on('REALPATH', (reqId, path) => {
    sftp.name(reqId, [{ filename: path, longname: path, attrs: attrsOf(0) }])
  })
  sftp.on('FCHMOD', (reqId: number) => { sftp.status(reqId, 0) })
  sftp.on('SETSTAT', (reqId: number) => { sftp.status(reqId, 0) })

  sftp.on('CLOSE', (reqId, handle) => {
    const entry = entryOf(handle)
    if (entry) files.set(entry.path, entry.data)
    handles.delete(handle.toString('utf8'))
    sftp.status(reqId, 0)
  })
}

async function startMockHost(): Promise<MockHost> {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  })
  const files = new Map<string, Buffer>()
  const commands: string[] = []
  const state = { connections: 0, authenticated: 0, failures: 0 }

  const server = new Server({ hostKeys: [privateKey] }, (client: Connection) => {
    state.connections += 1
    client.on('error', () => { /* Connection noise from negative tests. */ })
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password' && ctx.username === 'admin' && ctx.password === 'secret') {
        state.authenticated += 1
        ctx.accept()
        return
      }
      state.failures += 1
      // Stop offering password after a few failures so the client gives up.
      ctx.reject(state.failures > 2 ? [] : ['password'])
    })
    client.on('ready', () => {
      client.on('session', (accept) => {
        const session = accept()
        session.on('exec', (acceptExec, _rejectExec, info) => {
          const stream = acceptExec()
          commands.push(info.command)
          executeMockCommand(info.command, stream)
        })
        session.on('sftp', (acceptSftp) => {
          handleSftp(acceptSftp, files)
        })
      })
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { resolve() })
  })
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0

  return {
    port,
    files,
    commands,
    get connections() { return state.connections },
    get authenticated() { return state.authenticated },
    close: () => new Promise<void>((resolve) => {
      server.close(() => { resolve() })
    }),
  } as MockHost
}

describe('SshPool against an in-process SSH server', () => {
  let host: MockHost
  let pool: SshPool
  let remote: ServerConfig
  let workDir: string

  beforeAll(async () => {
    host = await startMockHost()
    pool = new SshPool({ idleTimeoutMs: 60_000 })
    remote = makeServer({ id: 'mock', port: host.port, password: 'secret' })
    workDir = await mkdtemp(join(process.cwd(), '.test-tmp-'))
  })

  afterAll(async () => {
    await pool.closeAll()
    await host.close()
    await rm(workDir, { recursive: true, force: true })
  })

  it('runs a command and returns stdout plus the exit code', async () => {
    const outcome = await pool.exec(remote, 'emit-hello', { timeoutMs: 5000, maxOutputBytes: MAX_OUTPUT })
    expect(outcome.exitCode).toBe(0)
    expect(outcome.timedOut).toBe(false)
    expect(outcome.stdout).toContain('hello from mock')
    expect(outcome.built.shell).toBe('powershell')
    expect(host.commands.at(-1)).toContain('-EncodedCommand')
  })

  it('preserves a non-zero exit code and stderr', async () => {
    const outcome = await pool.exec(remote, 'emit-stderr-and-fail', { timeoutMs: 5000, maxOutputBytes: MAX_OUTPUT })
    expect(outcome.exitCode).toBe(7)
    expect(outcome.stderr).toContain('boom')
  })

  it('reuses one pooled connection across calls', async () => {
    await pool.exec(remote, 'emit-hello', { timeoutMs: 5000, maxOutputBytes: MAX_OUTPUT })
    expect(host.authenticated).toBe(1)
    expect(host.connections).toBe(1)
  })

  it('caps oversized output and reports the elided byte count', async () => {
    const outcome = await pool.exec(remote, 'emit-big', { timeoutMs: 5000, maxOutputBytes: 1024 })
    expect(outcome.truncated).toBe(true)
    expect(outcome.stdout).toContain('bytes elided')
    expect(Buffer.byteLength(outcome.stdout)).toBeLessThanOrEqual(1024 + 80)
  })

  it('kills a command that exceeds its deadline', async () => {
    const outcome = await pool.exec(remote, 'sleep-forever', { timeoutMs: 250, maxOutputBytes: MAX_OUTPUT })
    expect(outcome.timedOut).toBe(true)
    expect(outcome.exitCode).toBeNull()
  })

  it('rejects a wrong password with an actionable message', async () => {
    const wrong = makeServer({ id: 'mock-bad', port: host.port, password: 'wrong' })
    await expect(pool.exec(wrong, 'emit-hello', { timeoutMs: 5000, maxOutputBytes: MAX_OUTPUT }))
      .rejects.toThrow(/SSH connection to "mock-bad"/)
  })

  it('writes and reads remote text over SFTP', async () => {
    const written = await pool.writeText(remote, 'C:/temp/note.txt', 'hello 云服务器')
    expect(written).toBe(Buffer.byteLength('hello 云服务器'))
    expect(host.files.get('C:/temp/note.txt')?.toString('utf8')).toBe('hello 云服务器')
    expect(await pool.readText(remote, 'C:/temp/note.txt')).toBe('hello 云服务器')
  })

  it('uploads and downloads a file end to end', async () => {
    const localPath = join(workDir, 'payload.txt')
    const payload = 'uploaded payload with 中文'
    await writeFile(localPath, payload, 'utf8')

    const uploaded = await pool.upload(remote, localPath, 'C:/temp/payload.txt')
    expect(uploaded).toBe(Buffer.byteLength(payload))
    expect(host.files.get('C:/temp/payload.txt')?.toString('utf8')).toBe(payload)

    const downloadedPath = join(workDir, 'downloaded.txt')
    const downloaded = await pool.download(remote, 'C:/temp/payload.txt', downloadedPath)
    expect(downloaded).toBe(Buffer.byteLength(payload))
    expect(await readFile(downloadedPath, 'utf8')).toBe(payload)
  })
})
