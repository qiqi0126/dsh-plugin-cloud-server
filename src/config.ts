import Schema from '@deepseek-ai/schemastery'

/** How a server authenticates an SSH hop. */
export type AuthMethod = 'password' | 'key' | 'agent'
/** Remote operating system, used to pick the default command wrapper. */
export type RemoteOs = 'windows' | 'linux'
/** Command interpreter on the remote host. `auto` follows {@link RemoteOs}. */
export type RemoteShell = 'auto' | 'powershell' | 'cmd' | 'bash'

/** One configured cloud server the model may operate. */
export interface ServerConfig {
  /** Stable identifier the model uses in tool calls, e.g. `web1`. */
  id: string
  /** Public hostname or IP address. */
  host: string
  /** SSH port. */
  port: number
  /** Login user. */
  username: string
  /** Authentication mechanism. */
  auth: AuthMethod
  /** Remote operating system. */
  os: RemoteOs
  /** Command interpreter; `auto` resolves from `os`. */
  shell: RemoteShell
  /** Password for `auth: password`. Marked secret in the schema. */
  password?: string
  /** Absolute path to an OpenSSH private key for `auth: key`. */
  privateKeyPath?: string
  /** Passphrase for the private key, when it is encrypted. */
  passphrase?: string
  /** Human-facing label shown in listings. */
  name?: string
  /** Free-form note describing what the server is for. */
  description?: string
  /** Free-form tags for filtering in listings. */
  tags: string[]
  /** Per-server override for the SSH connect timeout. */
  connectTimeoutMs?: number
}

/** Plugin configuration, validated by Schemastery at load time. */
export interface Config {
  /** Servers the model may target. */
  servers: ServerConfig[]
  /** Server id used when a call omits `server`. */
  defaultServer?: string
  /** Default SSH connect timeout in milliseconds. */
  connectTimeoutMs: number
  /** Default command timeout in milliseconds. */
  execTimeoutMs: number
  /** Per-stream output cap in bytes; excess is elided with a marker. */
  maxOutputBytes: number
  /** Close an idle pooled SSH connection after this many milliseconds. */
  idleTimeoutMs: number
  /** Ask the user to approve commands that match the destructive patterns. */
  approveDestructive: boolean
}

const OsSchema = Schema.union([Schema.const('windows'), Schema.const('linux')])
const ShellSchema = Schema.union([
  Schema.const('auto'),
  Schema.const('powershell'),
  Schema.const('cmd'),
  Schema.const('bash'),
])
const AuthSchema = Schema.union([
  Schema.const('password'),
  Schema.const('key'),
  Schema.const('agent'),
])

const ServerSchema = Schema.object({
  id: Schema.string().required().description('Stable id the model targets, e.g. "web1".'),
  host: Schema.string().required().description('Public hostname or IP address.'),
  port: Schema.natural().min(1).max(65535).default(22).description('SSH port.'),
  username: Schema.string().required().description('SSH login user.'),
  auth: AuthSchema.default('password').description('password | key | agent'),
  os: OsSchema.default('windows').description('windows | linux'),
  shell: ShellSchema.default('auto').description('auto | powershell | cmd | bash'),
  password: Schema.string().role('secret').description('Password for auth: password.'),
  privateKeyPath: Schema.string().description('Absolute path to an OpenSSH private key for auth: key.'),
  passphrase: Schema.string().role('secret').description('Passphrase for an encrypted private key.'),
  name: Schema.string().description('Human-facing label.'),
  description: Schema.string().description('What this server is for.'),
  tags: Schema.array(Schema.string()).default([]).description('Free-form tags.'),
  connectTimeoutMs: Schema.natural().min(1000).description('Per-server SSH connect timeout override.'),
})

/**
 * Schemastery schema. Loaded and validated by the harness; invalid values fail
 * loudly at load time instead of surfacing as confusing runtime errors.
 */
export const Config: Schema<Config> = Schema.object({
  servers: Schema.array(ServerSchema)
    .default([])
    .description('Cloud servers the model may operate over SSH.'),
  defaultServer: Schema.string().description('Server id used when a call omits `server`.'),
  connectTimeoutMs: Schema.natural()
    .default(20000)
    .description('Default SSH connect timeout (ms).'),
  execTimeoutMs: Schema.natural()
    .default(120000)
    .description('Default command timeout (ms).'),
  maxOutputBytes: Schema.natural()
    .default(65536)
    .description('Per-stream stdout/stderr cap in bytes.'),
  idleTimeoutMs: Schema.natural()
    .default(300000)
    .description('Idle pooled connection timeout (ms).'),
  approveDestructive: Schema.boolean()
    .default(true)
    .description('Ask the user before running commands that match the destructive patterns.'),
}) as unknown as Schema<Config>

/** Resolve the effective command wrapper for one server. */
export function resolveShell(server: Pick<ServerConfig, 'os' | 'shell'>): Exclude<RemoteShell, 'auto'> {
  if (server.shell !== 'auto') return server.shell
  return server.os === 'windows' ? 'powershell' : 'bash'
}

/** Find a configured server by id, or return undefined. */
export function findServer(config: Config, id: string | undefined): ServerConfig | undefined {
  const target = id ?? config.defaultServer
  if (!target) return undefined
  return config.servers.find(server => server.id === target)
}

/** List server ids for model-facing error messages. */
export function serverIds(config: Config): string {
  return config.servers.map(server => server.id).join(', ') || '(none configured)'
}
