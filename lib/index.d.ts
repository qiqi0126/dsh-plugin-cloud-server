import Schema from "@deepseek-ai/schemastery";
import { Context } from "@deepseek-ai/cordis";
/** How a server authenticates an SSH hop. */
type AuthMethod = 'password' | 'key' | 'agent';
/** Remote operating system, used to pick the default command wrapper. */
type RemoteOs = 'windows' | 'linux';
/** Command interpreter on the remote host. `auto` follows {@link RemoteOs}. */
type RemoteShell = 'auto' | 'powershell' | 'cmd' | 'bash';
/** One configured cloud server the model may operate. */
interface ServerConfig {
  /** Stable identifier the model uses in tool calls, e.g. `web1`. */
  id: string;
  /** Public hostname or IP address. */
  host: string;
  /** SSH port. */
  port: number;
  /** Login user. */
  username: string;
  /** Authentication mechanism. */
  auth: AuthMethod;
  /** Remote operating system. */
  os: RemoteOs;
  /** Command interpreter; `auto` resolves from `os`. */
  shell: RemoteShell;
  /** Password for `auth: password`. Marked secret in the schema. */
  password?: string;
  /** Absolute path to an OpenSSH private key for `auth: key`. */
  privateKeyPath?: string;
  /** Passphrase for the private key, when it is encrypted. */
  passphrase?: string;
  /** Human-facing label shown in listings. */
  name?: string;
  /** Free-form note describing what the server is for. */
  description?: string;
  /** Free-form tags for filtering in listings. */
  tags: string[];
  /** Per-server override for the SSH connect timeout. */
  connectTimeoutMs?: number;
}
/** Plugin configuration, validated by Schemastery at load time. */
interface Config {
  /** Servers the model may target. */
  servers: ServerConfig[];
  /** Server id used when a call omits `server`. */
  defaultServer?: string;
  /** Default SSH connect timeout in milliseconds. */
  connectTimeoutMs: number;
  /** Default command timeout in milliseconds. */
  execTimeoutMs: number;
  /** Per-stream output cap in bytes; excess is elided with a marker. */
  maxOutputBytes: number;
  /** Close an idle pooled SSH connection after this many milliseconds. */
  idleTimeoutMs: number;
  /** Ask the user to approve commands that match the destructive patterns. */
  approveDestructive: boolean;
}
/**
 * Schemastery schema. Loaded and validated by the harness; invalid values fail
 * loudly at load time instead of surfacing as confusing runtime errors.
 */
declare const Config: Schema<Config>;
declare const name = "dsh-plugin-cloud-server";
declare const inject: string[];
/**
 * Plugin entry point: own the SSH connection pool, register the `cloud_*` tools,
 * and gate destructive `cloud_exec` calls behind a user approval.
 */
declare function apply(ctx: Context, config: Config): void;
export { Config, apply, inject, name };