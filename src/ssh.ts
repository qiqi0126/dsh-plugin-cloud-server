import { readFile } from 'node:fs/promises'
import { Buffer } from 'node:buffer'

import { Client } from 'ssh2'
import type { ClientChannel, ConnectConfig, SFTPWrapper } from 'ssh2'

import type { ServerConfig } from './config'
import { buildCommand } from './command'
import type { BuiltCommand } from './command'
import { decodeBytes, decodePowerShellStream, truncateText } from './command'

/** Outcome of one remote command execution. */
export interface ExecOutcome {
  /** Process exit status, or null when the channel ended without one. */
  exitCode: number | null
  /** Signal that terminated the process, when the server reported one. */
  signal?: string
  /** Decoded stdout, already capped. */
  stdout: string
  /** Decoded stderr, already capped. */
  stderr: string
  /** Wall-clock duration in milliseconds. */
  durationMs: number
  /** True when the local deadline or caller cancellation killed the command. */
  timedOut: boolean
  /** True when stdout or stderr hit the configured byte cap. */
  truncated: boolean
  /** The wrapper that actually ran, for diagnostics. */
  built: BuiltCommand
}

/** Options accepted by {@link SshPool.exec}. */
export interface ExecOptions {
  /** Working directory on the remote host. */
  cwd?: string
  /** Local deadline in milliseconds. */
  timeoutMs: number
  /** Per-stream byte cap. */
  maxOutputBytes: number
  /** Caller cancellation. */
  signal?: AbortSignal
}

interface PoolEntry {
  client: Client
  lastUsed: number
}

interface PendingEntry {
  promise: Promise<Client>
}

/** Build a human-readable connect failure without leaking credentials. */
function connectError(server: ServerConfig, cause: unknown): Error {
  const reason = cause instanceof Error ? cause.message : String(cause)
  return new Error(
    `SSH connection to "${server.id}" (${server.host}:${server.port}, user ${server.username}) failed: ${reason}. `
    + 'Check that the host is reachable, the SSH port is open in the cloud security group, '
    + 'sshd is running on the server, and the configured credentials are correct.',
  )
}

/**
 * A small SSH connection pool keyed by server id.
 *
 * One TCP/SSH connection is reused across calls (commands, SFTP) until it is
 * closed by the peer or goes idle past `idleTimeoutMs`. Everything is torn down
 * from the plugin's disposer via {@link closeAll}.
 */
export class SshPool {
  private readonly entries = new Map<string, PoolEntry>()
  private readonly pending = new Map<string, PendingEntry>()
  private sweeper?: NodeJS.Timeout

  /** Start the idle-reaper. Returns a disposer; safe to call once per plugin. */
  startSweeper(): () => void {
    if (this.sweeper) return () => this.stopSweeper()
    this.sweeper = setInterval(() => { this.reapIdle() }, 30_000)
    this.sweeper.unref?.()
    return () => this.stopSweeper()
  }

  private stopSweeper(): void {
    if (!this.sweeper) return
    clearInterval(this.sweeper)
    this.sweeper = undefined
  }

  private reapIdle(): void {
    const now = Date.now()
    for (const [id, entry] of this.entries) {
      if (now - entry.lastUsed > this.idleTimeoutMs) {
        this.entries.delete(id)
        try {
          entry.client.end()
        } catch {
          // The connection is already gone; nothing left to release.
        }
      }
    }
  }

  private idleTimeoutMs: number

  constructor(options: { idleTimeoutMs: number }) {
    this.idleTimeoutMs = options.idleTimeoutMs
  }

  /** Close every pooled connection and stop the reaper. */
  async closeAll(): Promise<void> {
    this.stopSweeper()
    const clients: Client[] = []
    for (const entry of this.entries.values()) clients.push(entry.client)
    this.entries.clear()
    this.pending.clear()
    await Promise.all(clients.map(client => new Promise<void>(resolve => {
      try {
        client.once('close', () => resolve())
        client.end()
      } catch {
        resolve()
      }
      setTimeout(resolve, 1000).unref?.()
    })))
  }

  private async createClient(server: ServerConfig, connectTimeoutMs: number, signal?: AbortSignal): Promise<Client> {
    const client = new Client()
    const config: ConnectConfig = {
      host: server.host,
      port: server.port,
      username: server.username,
      readyTimeout: connectTimeoutMs,
      keepaliveInterval: 15_000,
      keepaliveCountMax: 3,
    }

    if (server.auth === 'password') {
      if (!server.password) throw new Error(`Server "${server.id}" uses password auth but no password is configured.`)
      config.password = server.password
    } else if (server.auth === 'key') {
      if (!server.privateKeyPath) throw new Error(`Server "${server.id}" uses key auth but no privateKeyPath is configured.`)
      try {
        config.privateKey = await readFile(server.privateKeyPath)
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err)
        throw new Error(`Server "${server.id}" could not read private key at ${server.privateKeyPath}: ${reason}`)
      }
      if (server.passphrase) config.passphrase = server.passphrase
    } else {
      // `pageant` is the practical Windows agent; elsewhere trust SSH_AUTH_SOCK.
      config.agent = process.platform === 'win32' ? 'pageant' : (process.env.SSH_AUTH_SOCK ?? '')
    }

    await new Promise<void>((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => finish(new Error(`SSH handshake timed out after ${connectTimeoutMs} ms`)), connectTimeoutMs + 2000)
      const onError = (err: Error) => finish(err)
      const onAbort = () => finish(new Error('SSH connection cancelled'))
      const cleanup = () => {
        clearTimeout(timer)
        client.off('error', onError)
        signal?.removeEventListener('abort', onAbort)
      }
      const finish = (err?: Error) => {
        if (settled) return
        settled = true
        cleanup()
        if (err) {
          try {
            client.end()
          } catch {
            // Best-effort teardown of a half-open connection.
          }
          reject(err)
        } else {
          resolve()
        }
      }
      client.once('ready', () => finish())
      client.on('error', onError)
      signal?.addEventListener('abort', onAbort, { once: true })
      try {
        client.connect(config)
      } catch (err) {
        finish(err instanceof Error ? err : new Error(String(err)))
      }
    }).catch(err => {
      throw connectError(server, err)
    })

    // Keep the pool consistent when the peer drops the connection.
    client.on('close', () => { this.entries.delete(server.id) })
    client.on('error', () => { this.entries.delete(server.id) })
    return client
  }

  private async acquire(server: ServerConfig, connectTimeoutMs: number, signal?: AbortSignal): Promise<Client> {
    const existing = this.entries.get(server.id)
    if (existing) {
      existing.lastUsed = Date.now()
      return existing.client
    }
    const inflight = this.pending.get(server.id)
    if (inflight) return inflight.promise
    const entry: PendingEntry = {
      promise: this.createClient(server, connectTimeoutMs, signal)
        .then(client => {
          this.entries.set(server.id, { client, lastUsed: Date.now() })
          return client
        })
        .finally(() => { this.pending.delete(server.id) }),
    }
    this.pending.set(server.id, entry)
    return entry.promise
  }

  /** Open (or reuse) a connection and run one command. */
  async exec(server: ServerConfig, command: string, options: ExecOptions): Promise<ExecOutcome> {
    const connectTimeoutMs = server.connectTimeoutMs ?? 20_000
    const client = await this.acquire(server, connectTimeoutMs, options.signal)
    const built = buildCommand({ command, cwd: options.cwd, server })
    const started = Date.now()

    return await new Promise<ExecOutcome>((resolve, reject) => {
      client.exec(built.wire, (err, stream) => {
        if (err) {
          reject(new Error(`Server "${server.id}" rejected the command channel: ${err.message}`))
          return
        }
        this.collect(server, stream, built, started, options, resolve)
      })
    })
  }

  private collect(
    server: ServerConfig,
    stream: ClientChannel,
    built: BuiltCommand,
    started: number,
    options: ExecOptions,
    resolve: (outcome: ExecOutcome) => void,
  ): void {
    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let finished = false
    let timedOut = false
    let timer: NodeJS.Timeout | undefined
    let fallback: NodeJS.Timeout | undefined

    const cleanup = () => {
      if (timer) clearTimeout(timer)
      if (fallback) clearTimeout(fallback)
      options.signal?.removeEventListener('abort', onAbort)
    }

    const finish = (exitCode: number | null, signal?: string) => {
      if (finished) return
      finished = true
      cleanup()
      const stdoutRaw = decodeBytes(Buffer.concat(stdoutChunks))
      const stderrRaw = decodePowerShellStream(decodeBytes(Buffer.concat(stderrChunks)))
      const stdout = truncateText(stdoutRaw, options.maxOutputBytes)
      const stderr = truncateText(stderrRaw, options.maxOutputBytes)
      resolve({
        exitCode,
        signal,
        stdout: stdout.text,
        stderr: stderr.text,
        durationMs: Date.now() - started,
        timedOut,
        truncated: stdout.truncated || stderr.truncated,
        built,
      })
    }

    const kill = () => {
      timedOut = true
      try {
        stream.signal('KILL')
      } catch {
        // Some servers reject channel signals; fall back to closing it.
      }
      // If the peer ignores the signal, force the channel shut.
      fallback = setTimeout(() => {
        try {
          stream.close()
        } catch {
          // Already closed.
        }
        finish(null, 'KILL')
      }, 1500)
      fallback.unref?.()
    }

    const onAbort = () => kill()

    timer = setTimeout(kill, options.timeoutMs)
    timer.unref?.()
    options.signal?.addEventListener('abort', onAbort, { once: true })

    stream.on('data', (chunk: Buffer) => { stdoutChunks.push(Buffer.from(chunk)) })
    stream.stderr.on('data', (chunk: Buffer) => { stderrChunks.push(Buffer.from(chunk)) })
    stream.on('close', (code: number | null, signal?: string) => finish(code ?? null, signal))
    stream.on('error', (err: Error) => {
      if (finished) return
      finished = true
      cleanup()
      resolve({
        exitCode: null,
        stdout: truncateText(decodeBytes(Buffer.concat(stdoutChunks)), options.maxOutputBytes).text,
        stderr: `${truncateText(decodePowerShellStream(decodeBytes(Buffer.concat(stderrChunks))), options.maxOutputBytes).text}\n[channel error] ${err.message}`,
        durationMs: Date.now() - started,
        timedOut,
        truncated: false,
        built,
      })
    })
  }

  /** Open an SFTP session on the pooled connection. */
  async sftp(server: ServerConfig, signal?: AbortSignal): Promise<SFTPWrapper> {
    const client = await this.acquire(server, server.connectTimeoutMs ?? 20_000, signal)
    return await new Promise<SFTPWrapper>((resolve, reject) => {
      client.sftp((err, sftp) => {
        if (err) {
          reject(new Error(`Server "${server.id}" refused an SFTP session: ${err.message}`))
          return
        }
        resolve(sftp)
      })
    })
  }

  /** Upload one local file to a remote path. */
  async upload(server: ServerConfig, localPath: string, remotePath: string, signal?: AbortSignal): Promise<number> {
    const sftp = await this.sftp(server, signal)
    await new Promise<void>((resolve, reject) => {
      sftp.fastPut(localPath, remotePath, err => {
        if (err) {
          reject(new Error(`Upload to "${server.id}:${remotePath}" failed: ${err.message}`))
          return
        }
        resolve()
      })
    }).finally(() => {
      try {
        sftp.end()
      } catch {
        // The SFTP channel is already gone.
      }
    })
    return Buffer.byteLength(await readFile(localPath))
  }

  /** Download one remote file to a local path. */
  async download(server: ServerConfig, remotePath: string, localPath: string, signal?: AbortSignal): Promise<number> {
    const sftp = await this.sftp(server, signal)
    await new Promise<void>((resolve, reject) => {
      sftp.fastGet(remotePath, localPath, err => {
        if (err) {
          reject(new Error(`Download of "${server.id}:${remotePath}" failed: ${err.message}`))
          return
        }
        resolve()
      })
    }).finally(() => {
      try {
        sftp.end()
      } catch {
        // The SFTP channel is already gone.
      }
    })
    return Buffer.byteLength(await readFile(localPath))
  }

  /** Write UTF-8 text directly to a remote file (no local temp file). */
  async writeText(server: ServerConfig, remotePath: string, content: string, signal?: AbortSignal): Promise<number> {
    const sftp = await this.sftp(server, signal)
    const payload = Buffer.from(content, 'utf8')
    await new Promise<void>((resolve, reject) => {
      sftp.writeFile(remotePath, payload, err => {
        if (err) {
          reject(new Error(`Writing "${server.id}:${remotePath}" failed: ${err.message}`))
          return
        }
        resolve()
      })
    }).finally(() => {
      try {
        sftp.end()
      } catch {
        // The SFTP channel is already gone.
      }
    })
    return payload.byteLength
  }

  /** Read one remote text file through SFTP. */
  async readText(server: ServerConfig, remotePath: string, signal?: AbortSignal): Promise<string> {
    const sftp = await this.sftp(server, signal)
    const payload = await new Promise<Buffer>((resolve, reject) => {
      sftp.readFile(remotePath, (err, data) => {
        if (err) {
          reject(new Error(`Reading "${server.id}:${remotePath}" failed: ${err.message}`))
          return
        }
        resolve(Buffer.isBuffer(data) ? data : Buffer.from(data))
      })
    }).finally(() => {
      try {
        sftp.end()
      } catch {
        // The SFTP channel is already gone.
      }
    })
    return decodeBytes(payload)
  }
}
