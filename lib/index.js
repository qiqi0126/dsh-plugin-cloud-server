import Schema from "@deepseek-ai/schemastery";
import { Buffer } from "node:buffer";
import { readFile } from "node:fs/promises";
import { Client } from "ssh2";
import { resolve } from "node:path";
import { defineTool } from "@deepseek-ai/dsh-tools";
// src/config.ts
const OsSchema = Schema.union([Schema.const("windows"), Schema.const("linux")]);
const ShellSchema = Schema.union([
	Schema.const("auto"),
	Schema.const("powershell"),
	Schema.const("cmd"),
	Schema.const("bash")
]);
const AuthSchema = Schema.union([
	Schema.const("password"),
	Schema.const("key"),
	Schema.const("agent")
]);
const ServerSchema = Schema.object({
	id: Schema.string().required().description("Stable id the model targets, e.g. \"web1\"."),
	host: Schema.string().required().description("Public hostname or IP address."),
	port: Schema.natural().min(1).max(65535).default(22).description("SSH port."),
	username: Schema.string().required().description("SSH login user."),
	auth: AuthSchema.default("password").description("password | key | agent"),
	os: OsSchema.default("windows").description("windows | linux"),
	shell: ShellSchema.default("auto").description("auto | powershell | cmd | bash"),
	password: Schema.string().role("secret").description("Password for auth: password."),
	privateKeyPath: Schema.string().description("Absolute path to an OpenSSH private key for auth: key."),
	passphrase: Schema.string().role("secret").description("Passphrase for an encrypted private key."),
	name: Schema.string().description("Human-facing label."),
	description: Schema.string().description("What this server is for."),
	tags: Schema.array(Schema.string()).default([]).description("Free-form tags."),
	connectTimeoutMs: Schema.natural().min(1e3).description("Per-server SSH connect timeout override.")
});
/**
* Schemastery schema. Loaded and validated by the harness; invalid values fail
* loudly at load time instead of surfacing as confusing runtime errors.
*/
const Config = Schema.object({
	servers: Schema.array(ServerSchema).default([]).description("Cloud servers the model may operate over SSH."),
	defaultServer: Schema.string().description("Server id used when a call omits `server`."),
	connectTimeoutMs: Schema.natural().default(2e4).description("Default SSH connect timeout (ms)."),
	execTimeoutMs: Schema.natural().default(12e4).description("Default command timeout (ms)."),
	maxOutputBytes: Schema.natural().default(65536).description("Per-stream stdout/stderr cap in bytes."),
	idleTimeoutMs: Schema.natural().default(3e5).description("Idle pooled connection timeout (ms)."),
	approveDestructive: Schema.boolean().default(true).description("Ask the user before running commands that match the destructive patterns.")
});
/** Resolve the effective command wrapper for one server. */
function resolveShell(server) {
	if (server.shell !== "auto") return server.shell;
	return server.os === "windows" ? "powershell" : "bash";
}
/** Find a configured server by id, or return undefined. */
function findServer(config, id) {
	const target = id ?? config.defaultServer;
	if (!target) return void 0;
	return config.servers.find((server) => server.id === target);
}
/** List server ids for model-facing error messages. */
function serverIds(config) {
	return config.servers.map((server) => server.id).join(", ") || "(none configured)";
}
// src/command.ts
const POWERSHELL_HEADER = [
	"$ErrorActionPreference = 'Continue'",
	"[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
	"$OutputEncoding = [System.Text.Encoding]::UTF8",
	"$ProgressPreference = 'SilentlyContinue'"
].join("\n");
/** Quote one string for PowerShell single-quoted literal syntax. */
function quotePowerShell(value) {
	return `'${value.replace(/'/g, "''")}'`;
}
/** Quote one string for POSIX shell single-quoted literal syntax. */
function quotePosix(value) {
	return `'${value.replace(/'/g, "'\\''")}'`;
}
/**
* Wrap a user command into a PowerShell script that sets a UTF-8 console,
* optionally changes directory, runs the command, and propagates its exit code.
* The script is later sent through `-EncodedCommand`, so quoting is irrelevant.
*/
function buildPowerShellScript(command, cwd) {
	const lines = [POWERSHELL_HEADER];
	if (cwd) lines.push(`Set-Location -LiteralPath ${quotePowerShell(cwd)}`);
	lines.push(command);
	lines.push("if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }");
	lines.push("if (-not $?) { exit 1 }");
	lines.push("exit 0");
	return lines.join("\n");
}
/** Build the single-line SSH command that runs a PowerShell script. */
function buildPowerShellCommand(command, cwd) {
	const script = buildPowerShellScript(command, cwd);
	return {
		shell: "powershell",
		script,
		wire: `powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${Buffer.from(script, "utf16le").toString("base64")}`
	};
}
/** Build the single-line SSH command that runs a cmd.exe batch line. */
function buildCmdCommand(command, cwd) {
	const body = cwd ? `cd /d "${cwd}" && ${command}` : command;
	return {
		shell: "cmd",
		script: body,
		wire: `cmd.exe /d /s /c "${body.replace(/"/g, "\\\"")}"`
	};
}
/**
* Build the single-line SSH command that runs a POSIX shell script.
*
* The script travels base64-encoded so newlines and quotes survive every layer
* of shell and SSH parsing; the remote login shell only ever sees an ASCII
* pipeline. `bash` exits with the script's last status, which the exec channel
* reports back as the call's exit code.
*/
function buildBashCommand(command, cwd) {
	const script = `${cwd ? `cd -- ${quotePosix(cwd)} || exit 1\n` : ""}${command}\nexit $?\n`;
	return {
		shell: "bash",
		script,
		wire: `echo ${Buffer.from(script, "utf8").toString("base64")} | base64 -d | bash`
	};
}
/** Build the wrapper that runs one model command on one configured server. */
function buildCommand(request) {
	switch (resolveShell(request.server)) {
		case "powershell": return buildPowerShellCommand(request.command, request.cwd);
		case "cmd": return buildCmdCommand(request.command, request.cwd);
		case "bash": return buildBashCommand(request.command, request.cwd);
	}
}
/** Patterns that warrant a human decision before touching a live server. */
const DESTRUCTIVE_PATTERNS = [
	{
		label: "disk-format",
		pattern: /\bformat(?:\.com)?\s+[a-z]:/i
	},
	{
		label: "diskpart",
		pattern: /\bdiskpart\b/i
	},
	{
		label: "recursive-delete",
		pattern: /\bremove-item\b[^\n]*-(?:recurse|force)/i
	},
	{
		label: "recursive-delete",
		pattern: /\b(?:rd|rmdir|del)\b[^\n]*\/s/i
	},
	{
		label: "rm-recursive",
		pattern: /\brm\s+(?:-[a-z]*[rf][a-z]*\s+)+(?:\/|\*|~|\$HOME)/i
	},
	{
		label: "rm-recursive",
		pattern: /\brm\s+-[rf]{1,2}\b/i
	},
	{
		label: "mkfs",
		pattern: /\bmkfs(?:\.[a-z0-9]+)?\b/i
	},
	{
		label: "raw-disk-write",
		pattern: /\bdd\b[^\n]*\bof=\/dev\//i
	},
	{
		label: "shutdown",
		pattern: /\b(?:shutdown|reboot|poweroff|halt)\b/i
	},
	{
		label: "shutdown",
		pattern: /\b(?:stop-computer|restart-computer)\b/i
	},
	{
		label: "boot-config",
		pattern: /\bbcdedit\b/i
	},
	{
		label: "registry-delete",
		pattern: /\breg(?:\.exe)?\s+delete\b/i
	},
	{
		label: "ownership",
		pattern: /\b(?:takeown|icacls)\b/i
	},
	{
		label: "account-delete",
		pattern: /\bnet\s+user\b[^\n]*\/delete/i
	},
	{
		label: "account-delete",
		pattern: /\b(?:userdel|groupdel)\b/i
	},
	{
		label: "firewall",
		pattern: /\b(?:netsh\s+advfirewall|disable-netfirewallrule|set-netfirewallprofile)\b/i
	},
	{
		label: "service-control",
		pattern: /\b(?:stop-service|restart-service|sc(?:\.exe)?\s+stop|systemctl\s+(?:stop|disable))\b/i
	},
	{
		label: "execution-policy",
		pattern: /\bset-executionpolicy\b/i
	},
	{
		label: "remote-script",
		pattern: /\|\s*(?:ba|z|k)?sh\b/i
	}
];
/**
* Return the first destructive-pattern label matched by `command`, or null.
* Detection is advisory: a match turns into an approval prompt, never a deny.
*/
function findDestructive(command) {
	for (const { label, pattern } of DESTRUCTIVE_PATTERNS) if (pattern.test(command)) return label;
	return null;
}
const utf8Fatal = new TextDecoder("utf-8", { fatal: true });
/**
* Decode the CLIXML envelope PowerShell writes to a non-console stderr.
*
* `powershell.exe -EncodedCommand` serializes its error stream as CLIXML when
* stderr is a pipe (the normal SSH case), so a failing command arrives as
* `#< CLIXML <Objs ...>` instead of readable text. Rebuilding the `<S S="Error">`
* payloads keeps the model-facing stderr useful; anything else passes through
* untouched.
*/
function decodePowerShellStream(text) {
	if (!text.trimStart().startsWith("#< CLIXML")) return text;
	const chunks = [];
	const pattern = /<S S="(?:Error|Warning)">([\s\S]*?)<\/S>/g;
	let match;
	while ((match = pattern.exec(text)) !== null) chunks.push(decodeClixmlText(match[1]));
	if (chunks.length === 0) return text;
	return chunks.join("");
}
/** Undo CLIXML character escapes and XML entities in one error payload. */
function decodeClixmlText(value) {
	return value.replace(/_x([0-9A-Fa-f]{4})_/g, (_whole, hex) => String.fromCharCode(Number.parseInt(hex, 16))).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}
/**
* Decode a remote byte stream. Windows hosts frequently mix UTF-8 (PowerShell
* output) with legacy code-page bytes (native tools); a strict UTF-8 attempt
* followed by a GBK fallback keeps both readable.
*/
function decodeBytes(bytes) {
	try {
		return utf8Fatal.decode(bytes);
	} catch {
		try {
			return new TextDecoder("gbk").decode(bytes);
		} catch {
			return new TextDecoder("utf-8").decode(bytes);
		}
	}
}
/** Elided-output marker inserted between the kept head and tail. */
function truncationMarker(droppedBytes) {
	return `\n... [${droppedBytes} bytes elided] ...\n`;
}
/**
* Cap a text stream at `maxBytes` while keeping both ends readable: the head is
* usually the command banner, the tail usually the error. The marker reports
* exactly how many bytes were dropped.
*/
function truncateText(text, maxBytes) {
	const total = Buffer.byteLength(text);
	if (total <= maxBytes) return {
		text,
		truncated: false
	};
	const headBytes = Math.floor(maxBytes * .6);
	const tailBytes = maxBytes - headBytes;
	const buffer = Buffer.from(text, "utf8");
	const head = buffer.subarray(0, headBytes).toString("utf8");
	const tail = buffer.subarray(buffer.length - tailBytes).toString("utf8");
	return {
		text: `${head}${truncationMarker(total - maxBytes)}${tail}`,
		truncated: true
	};
}
// src/ssh.ts
/** Build a human-readable connect failure without leaking credentials. */
function connectError(server, cause) {
	const reason = cause instanceof Error ? cause.message : String(cause);
	return /* @__PURE__ */ new Error(`SSH connection to "${server.id}" (${server.host}:${server.port}, user ${server.username}) failed: ${reason}. Check that the host is reachable, the SSH port is open in the cloud security group, sshd is running on the server, and the configured credentials are correct.`);
}
/**
* A small SSH connection pool keyed by server id.
*
* One TCP/SSH connection is reused across calls (commands, SFTP) until it is
* closed by the peer or goes idle past `idleTimeoutMs`. Everything is torn down
* from the plugin's disposer via {@link closeAll}.
*/
var SshPool = class {
	entries = /* @__PURE__ */ new Map();
	pending = /* @__PURE__ */ new Map();
	sweeper;
	/** Start the idle-reaper. Returns a disposer; safe to call once per plugin. */
	startSweeper() {
		if (this.sweeper) return () => this.stopSweeper();
		this.sweeper = setInterval(() => {
			this.reapIdle();
		}, 3e4);
		this.sweeper.unref?.();
		return () => this.stopSweeper();
	}
	stopSweeper() {
		if (!this.sweeper) return;
		clearInterval(this.sweeper);
		this.sweeper = void 0;
	}
	reapIdle() {
		const now = Date.now();
		for (const [id, entry] of this.entries) if (now - entry.lastUsed > this.idleTimeoutMs) {
			this.entries.delete(id);
			try {
				entry.client.end();
			} catch {}
		}
	}
	idleTimeoutMs;
	constructor(options) {
		this.idleTimeoutMs = options.idleTimeoutMs;
	}
	/** Close every pooled connection and stop the reaper. */
	async closeAll() {
		this.stopSweeper();
		const clients = [];
		for (const entry of this.entries.values()) clients.push(entry.client);
		this.entries.clear();
		this.pending.clear();
		await Promise.all(clients.map((client) => new Promise((resolve) => {
			try {
				client.once("close", () => resolve());
				client.end();
			} catch {
				resolve();
			}
			setTimeout(resolve, 1e3).unref?.();
		})));
	}
	async createClient(server, connectTimeoutMs, signal) {
		const client = new Client();
		const config = {
			host: server.host,
			port: server.port,
			username: server.username,
			readyTimeout: connectTimeoutMs,
			keepaliveInterval: 15e3,
			keepaliveCountMax: 3
		};
		if (server.auth === "password") {
			if (!server.password) throw new Error(`Server "${server.id}" uses password auth but no password is configured.`);
			config.password = server.password;
		} else if (server.auth === "key") {
			if (!server.privateKeyPath) throw new Error(`Server "${server.id}" uses key auth but no privateKeyPath is configured.`);
			try {
				config.privateKey = await readFile(server.privateKeyPath);
			} catch (err) {
				const reason = err instanceof Error ? err.message : String(err);
				throw new Error(`Server "${server.id}" could not read private key at ${server.privateKeyPath}: ${reason}`);
			}
			if (server.passphrase) config.passphrase = server.passphrase;
		} else config.agent = process.platform === "win32" ? "pageant" : process.env.SSH_AUTH_SOCK ?? "";
		await new Promise((resolve, reject) => {
			let settled = false;
			const timer = setTimeout(() => finish(/* @__PURE__ */ new Error(`SSH handshake timed out after ${connectTimeoutMs} ms`)), connectTimeoutMs + 2e3);
			const onError = (err) => finish(err);
			const onAbort = () => finish(/* @__PURE__ */ new Error("SSH connection cancelled"));
			const cleanup = () => {
				clearTimeout(timer);
				client.off("error", onError);
				signal?.removeEventListener("abort", onAbort);
			};
			const finish = (err) => {
				if (settled) return;
				settled = true;
				cleanup();
				if (err) {
					try {
						client.end();
					} catch {}
					reject(err);
				} else resolve();
			};
			client.once("ready", () => finish());
			client.on("error", onError);
			signal?.addEventListener("abort", onAbort, { once: true });
			try {
				client.connect(config);
			} catch (err) {
				finish(err instanceof Error ? err : new Error(String(err)));
			}
		}).catch((err) => {
			throw connectError(server, err);
		});
		client.on("close", () => {
			this.entries.delete(server.id);
		});
		client.on("error", () => {
			this.entries.delete(server.id);
		});
		return client;
	}
	async acquire(server, connectTimeoutMs, signal) {
		const existing = this.entries.get(server.id);
		if (existing) {
			existing.lastUsed = Date.now();
			return existing.client;
		}
		const inflight = this.pending.get(server.id);
		if (inflight) return inflight.promise;
		const entry = { promise: this.createClient(server, connectTimeoutMs, signal).then((client) => {
			this.entries.set(server.id, {
				client,
				lastUsed: Date.now()
			});
			return client;
		}).finally(() => {
			this.pending.delete(server.id);
		}) };
		this.pending.set(server.id, entry);
		return entry.promise;
	}
	/** Open (or reuse) a connection and run one command. */
	async exec(server, command, options) {
		const connectTimeoutMs = server.connectTimeoutMs ?? 2e4;
		const client = await this.acquire(server, connectTimeoutMs, options.signal);
		const built = buildCommand({
			command,
			cwd: options.cwd,
			server
		});
		const started = Date.now();
		return await new Promise((resolve, reject) => {
			client.exec(built.wire, (err, stream) => {
				if (err) {
					reject(/* @__PURE__ */ new Error(`Server "${server.id}" rejected the command channel: ${err.message}`));
					return;
				}
				this.collect(server, stream, built, started, options, resolve);
			});
		});
	}
	collect(server, stream, built, started, options, resolve) {
		const stdoutChunks = [];
		const stderrChunks = [];
		let finished = false;
		let timedOut = false;
		let timer;
		let fallback;
		const cleanup = () => {
			if (timer) clearTimeout(timer);
			if (fallback) clearTimeout(fallback);
			options.signal?.removeEventListener("abort", onAbort);
		};
		const finish = (exitCode, signal) => {
			if (finished) return;
			finished = true;
			cleanup();
			const stdoutRaw = decodeBytes(Buffer.concat(stdoutChunks));
			const stderrRaw = decodePowerShellStream(decodeBytes(Buffer.concat(stderrChunks)));
			const stdout = truncateText(stdoutRaw, options.maxOutputBytes);
			const stderr = truncateText(stderrRaw, options.maxOutputBytes);
			resolve({
				exitCode,
				signal,
				stdout: stdout.text,
				stderr: stderr.text,
				durationMs: Date.now() - started,
				timedOut,
				truncated: stdout.truncated || stderr.truncated,
				built
			});
		};
		const kill = () => {
			timedOut = true;
			try {
				stream.signal("KILL");
			} catch {}
			fallback = setTimeout(() => {
				try {
					stream.close();
				} catch {}
				finish(null, "KILL");
			}, 1500);
			fallback.unref?.();
		};
		const onAbort = () => kill();
		timer = setTimeout(kill, options.timeoutMs);
		timer.unref?.();
		options.signal?.addEventListener("abort", onAbort, { once: true });
		stream.on("data", (chunk) => {
			stdoutChunks.push(Buffer.from(chunk));
		});
		stream.stderr.on("data", (chunk) => {
			stderrChunks.push(Buffer.from(chunk));
		});
		stream.on("close", (code, signal) => finish(code ?? null, signal));
		stream.on("error", (err) => {
			if (finished) return;
			finished = true;
			cleanup();
			resolve({
				exitCode: null,
				stdout: truncateText(decodeBytes(Buffer.concat(stdoutChunks)), options.maxOutputBytes).text,
				stderr: `${truncateText(decodePowerShellStream(decodeBytes(Buffer.concat(stderrChunks))), options.maxOutputBytes).text}\n[channel error] ${err.message}`,
				durationMs: Date.now() - started,
				timedOut,
				truncated: false,
				built
			});
		});
	}
	/** Open an SFTP session on the pooled connection. */
	async sftp(server, signal) {
		const client = await this.acquire(server, server.connectTimeoutMs ?? 2e4, signal);
		return await new Promise((resolve, reject) => {
			client.sftp((err, sftp) => {
				if (err) {
					reject(/* @__PURE__ */ new Error(`Server "${server.id}" refused an SFTP session: ${err.message}`));
					return;
				}
				resolve(sftp);
			});
		});
	}
	/** Upload one local file to a remote path. */
	async upload(server, localPath, remotePath, signal) {
		const sftp = await this.sftp(server, signal);
		await new Promise((resolve, reject) => {
			sftp.fastPut(localPath, remotePath, (err) => {
				if (err) {
					reject(/* @__PURE__ */ new Error(`Upload to "${server.id}:${remotePath}" failed: ${err.message}`));
					return;
				}
				resolve();
			});
		}).finally(() => {
			try {
				sftp.end();
			} catch {}
		});
		return Buffer.byteLength(await readFile(localPath));
	}
	/** Download one remote file to a local path. */
	async download(server, remotePath, localPath, signal) {
		const sftp = await this.sftp(server, signal);
		await new Promise((resolve, reject) => {
			sftp.fastGet(remotePath, localPath, (err) => {
				if (err) {
					reject(/* @__PURE__ */ new Error(`Download of "${server.id}:${remotePath}" failed: ${err.message}`));
					return;
				}
				resolve();
			});
		}).finally(() => {
			try {
				sftp.end();
			} catch {}
		});
		return Buffer.byteLength(await readFile(localPath));
	}
	/** Write UTF-8 text directly to a remote file (no local temp file). */
	async writeText(server, remotePath, content, signal) {
		const sftp = await this.sftp(server, signal);
		const payload = Buffer.from(content, "utf8");
		await new Promise((resolve, reject) => {
			sftp.writeFile(remotePath, payload, (err) => {
				if (err) {
					reject(/* @__PURE__ */ new Error(`Writing "${server.id}:${remotePath}" failed: ${err.message}`));
					return;
				}
				resolve();
			});
		}).finally(() => {
			try {
				sftp.end();
			} catch {}
		});
		return payload.byteLength;
	}
	/** Read one remote text file through SFTP. */
	async readText(server, remotePath, signal) {
		const sftp = await this.sftp(server, signal);
		return decodeBytes(await new Promise((resolve, reject) => {
			sftp.readFile(remotePath, (err, data) => {
				if (err) {
					reject(/* @__PURE__ */ new Error(`Reading "${server.id}:${remotePath}" failed: ${err.message}`));
					return;
				}
				resolve(Buffer.isBuffer(data) ? data : Buffer.from(data));
			});
		}).finally(() => {
			try {
				sftp.end();
			} catch {}
		}));
	}
};
// src/tools.ts
/** Schema node for one disk row. */
const DiskSchema = {
	type: "object",
	additionalProperties: false,
	properties: {
		mount: { type: "string" },
		totalMB: { type: "integer" },
		freeMB: { type: "integer" }
	}
};
/** Resolve the server named by a call, or fail with the configured ids. */
function requireServer(config, id) {
	const server = findServer(config, id);
	if (!server) throw new Error(id ? `Unknown server "${id}". Configured servers: ${serverIds(config)}.` : `No server given and no defaultServer configured. Configured servers: ${serverIds(config)}.`);
	return server;
}
/** Clamp a model-supplied timeout into the supported window. */
function resolveTimeout(config, requested) {
	if (requested === void 0) return config.execTimeoutMs;
	if (!Number.isFinite(requested) || requested < 1) throw new Error(`timeoutMs must be a positive number, got ${requested}.`);
	return Math.min(Math.max(Math.floor(requested), 1e3), 36e5);
}
/** Turn a pool outcome into the model-facing text block. */
function renderExec(value) {
	const status = value.timedOut ? `timed out after ${value.durationMs} ms` : value.exitCode !== null ? `exit ${value.exitCode}` : `terminated${value.signal ? ` by ${value.signal}` : ""}`;
	const parts = [`[${value.server}] ${status} in ${value.durationMs} ms`];
	if (value.stdout) parts.push(value.stdout.trimEnd());
	if (value.stderr) parts.push(`[stderr]\n${value.stderr.trimEnd()}`);
	if (value.truncated) parts.push("[output truncated: raise maxOutputBytes to see more]");
	if (value.timedOut) parts.push("[command killed by the local deadline; raise timeoutMs for long tasks]");
	return parts.join("\n");
}
/** Parse the Windows info JSON emitted by the PowerShell probe. */
function parseWindowsInfo(raw) {
	const start = raw.indexOf("{");
	const end = raw.lastIndexOf("}");
	if (start < 0 || end <= start) return void 0;
	try {
		return JSON.parse(raw.slice(start, end + 1));
	} catch {
		return;
	}
}
/** Parse the key=value probe emitted by the POSIX shell. */
function parsePosixInfo(raw) {
	const values = {};
	const disks = [];
	for (const line of raw.split(/\r?\n/)) {
		const match = /^([A-Z]+)=(.*)$/.exec(line.trim());
		if (!match) continue;
		const [, key, value] = match;
		if (key === "DISK") {
			const [mount, totalKb, freeKb] = value.split("|");
			if (mount) disks.push({
				mount,
				totalMB: Math.round(Number(totalKb) / 1024),
				freeMB: Math.round(Number(freeKb) / 1024)
			});
			continue;
		}
		values[key] = value;
	}
	if (!values.HOSTNAME && !values.OSVERSION) return void 0;
	return {
		hostname: values.HOSTNAME ?? "",
		osVersion: values.OSVERSION ?? "",
		cpuCores: Number(values.CPUCORES ?? 0) || 0,
		memoryTotalMB: Math.round((Number(values.MEMTOTALKB ?? 0) || 0) / 1024),
		memoryFreeMB: Math.round((Number(values.MEMFREEKB ?? 0) || 0) / 1024),
		uptimeSeconds: Number(values.UPTIMESECS ?? values.UPTIMESECONDS ?? 0) || 0,
		disks
	};
}
/** Probe script for Windows hosts (PowerShell). */
const WINDOWS_INFO_SCRIPT = [
	"$ErrorActionPreference = 'SilentlyContinue'",
	"$os = Get-CimInstance Win32_OperatingSystem",
	"$cs = Get-CimInstance Win32_ComputerSystem",
	"$disks = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { [pscustomobject]@{ mount=$_.DeviceID; totalMB=[int]([math]::Round($_.Size/1MB)); freeMB=[int]([math]::Round($_.FreeSpace/1MB)) } })",
	"[pscustomobject]@{",
	"  hostname=$env:COMPUTERNAME",
	"  osVersion=(\"{0} {1}\" -f $os.Caption, $os.Version)",
	"  cpuCores=[int]$cs.NumberOfLogicalProcessors",
	"  memoryTotalMB=[int]([math]::Round($cs.TotalPhysicalMemory/1MB))",
	"  memoryFreeMB=[int]([math]::Round($os.FreePhysicalMemory/1KB))",
	"  uptimeSeconds=[int]((Get-Date) - $os.LastBootUpTime).TotalSeconds",
	"  disks=$disks",
	"} | ConvertTo-Json -Depth 5 -Compress"
].join("\n");
/** Probe script for POSIX hosts. */
const POSIX_INFO_SCRIPT = [
	"echo \"HOSTNAME=$(hostname 2>/dev/null || uname -n)\"",
	"echo \"OSVERSION=$(uname -srm 2>/dev/null)\"",
	"echo \"CPUCORES=$(nproc 2>/dev/null || grep -c ^processor /proc/cpuinfo 2>/dev/null)\"",
	"awk -F: '/^MemTotal/{gsub(/ /,\"\",$2); print \"MEMTOTALKB=\" $2}' /proc/meminfo 2>/dev/null",
	"awk -F: '/^MemAvailable/{gsub(/ /,\"\",$2); print \"MEMFREEKB=\" $2}' /proc/meminfo 2>/dev/null",
	"echo \"UPTIMESECONDS=$(cut -d. -f1 /proc/uptime 2>/dev/null)\"",
	"df -Pk 2>/dev/null | awk 'NR>1 {print \"DISK=\" $6 \"|\" $2 \"|\" $4}'"
].join("\n");
/** Register every `cloud_*` tool on the plugin context. */
function registerTools(ctx, config, pool) {
	ctx.tools.register(defineTool({
		name: "cloud_servers",
		description: "List the cloud servers this session can operate over SSH. Call this first when you do not know which server ids are configured. Set check=true to open a real SSH connection to each server and report reachability and latency.",
		parameters: {
			server: {
				type: "string",
				description: "Only inspect this configured server id. Omit to list every configured server."
			},
			check: {
				type: "boolean",
				description: "Open a real SSH connection and verify reachability (slower). Default false."
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					servers: {
						type: "array",
						items: {
							type: "object",
							additionalProperties: false,
							properties: {
								id: { type: "string" },
								name: { type: "string" },
								host: { type: "string" },
								port: { type: "integer" },
								username: { type: "string" },
								os: { type: "string" },
								shell: { type: "string" },
								auth: { type: "string" },
								description: { type: "string" },
								tags: {
									type: "array",
									items: { type: "string" }
								},
								status: {
									type: "string",
									enum: [
										"configured",
										"online",
										"offline"
									]
								},
								latencyMs: { oneOf: [{ type: "integer" }, { type: "null" }] },
								error: { type: "string" }
							}
						}
					},
					defaultServer: { type: "string" }
				}
			},
			render: (_args, value) => {
				const lines = (value.servers ?? []).map((server) => {
					const status = server.status === "online" ? `online (${server.latencyMs ?? 0} ms)` : server.status === "offline" ? `offline: ${server.error || "unreachable"}` : "configured (not checked)";
					return `- ${server.name ? `${server.id} "${server.name}"` : server.id} · ${server.username}@${server.host}:${server.port} · ${server.os}/${server.shell} · ${status}`;
				});
				const hint = value.defaultServer ? `\nDefault server: ${value.defaultServer}` : "";
				return [{
					type: "text",
					text: lines.join("\n") + hint
				}];
			}
		},
		async execute(args, exec) {
			const targets = args.server ? [requireServer(config, args.server)] : config.servers;
			const shouldCheck = args.check === true;
			return {
				servers: await Promise.all(targets.map(async (server) => {
					const base = {
						id: server.id,
						name: server.name ?? "",
						host: server.host,
						port: server.port,
						username: server.username,
						os: server.os,
						shell: server.shell,
						auth: server.auth,
						description: server.description ?? "",
						tags: server.tags
					};
					if (!shouldCheck) return {
						...base,
						status: "configured",
						latencyMs: null,
						error: ""
					};
					const started = Date.now();
					try {
						const outcome = await pool.exec(server, "echo dsh-cloud-server-ok", {
							timeoutMs: 15e3,
							maxOutputBytes: 4096,
							signal: exec.signal
						});
						const ok = outcome.exitCode === 0 && outcome.stdout.includes("dsh-cloud-server-ok");
						return {
							...base,
							status: ok ? "online" : "offline",
							latencyMs: Date.now() - started,
							error: ok ? "" : `exit ${outcome.exitCode ?? "unknown"}: ${truncateText(outcome.stderr, 400).text}`
						};
					} catch (err) {
						return {
							...base,
							status: "offline",
							latencyMs: Date.now() - started,
							error: err instanceof Error ? err.message : String(err)
						};
					}
				})),
				defaultServer: config.defaultServer ?? ""
			};
		}
	}));
	ctx.tools.register(defineTool({
		name: "cloud_exec",
		description: "Run one command on a configured cloud server over SSH and return stdout, stderr and the exit code. Windows servers default to PowerShell (the command is wrapped safely and executed with -EncodedCommand); Linux servers default to bash. Use cwd to change directory, timeoutMs for long-running work. This is a real remote shell: destructive commands ask the user for approval before they run.",
		parameters: {
			server: {
				type: "string",
				description: "Configured server id. Omit to use the plugin defaultServer."
			},
			command: {
				type: "string",
				required: true,
				description: "Command text. On Windows it runs as a PowerShell script (multi-line allowed); on Linux as a bash script."
			},
			cwd: {
				type: "string",
				description: "Absolute working directory on the remote host. Omit to keep the login directory."
			},
			timeoutMs: {
				type: "integer",
				description: "Local deadline in milliseconds. Defaults to the plugin execTimeoutMs (120000)."
			},
			shell: {
				type: "string",
				enum: [
					"auto",
					"powershell",
					"cmd",
					"bash"
				],
				description: "Override the interpreter for this call. Defaults to the server configuration."
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					server: { type: "string" },
					exitCode: { oneOf: [{ type: "integer" }, { type: "null" }] },
					signal: { type: "string" },
					stdout: { type: "string" },
					stderr: { type: "string" },
					durationMs: { type: "integer" },
					timedOut: { type: "boolean" },
					truncated: { type: "boolean" }
				}
			},
			render: (_args, value) => [{
				type: "text",
				text: renderExec({
					server: value.server ?? "",
					exitCode: value.exitCode ?? null,
					signal: value.signal,
					stdout: value.stdout ?? "",
					stderr: value.stderr ?? "",
					durationMs: value.durationMs ?? 0,
					timedOut: value.timedOut === true,
					truncated: value.truncated === true
				})
			}],
			presentationMeta: (_args, value) => ({
				server: value.server ?? "",
				exitCode: value.exitCode ?? null,
				output: [value.stdout ?? "", value.stderr ?? ""].filter((part) => part.length > 0).join("\n"),
				timedOut: value.timedOut === true
			})
		},
		presentCall: (args) => ({
			card: "terminal",
			title: args.command,
			description: `Run on ${args.server ?? "the default server"}`,
			cwd: args.cwd
		}),
		presentResult: (args, result) => {
			const meta = result.meta;
			if (!meta) return { card: "generic" };
			return {
				card: "terminal",
				title: `${meta.server ?? args.server ?? "server"}: ${args.command}`,
				output: meta.output ?? "",
				exitCode: typeof meta.exitCode === "number" ? meta.exitCode : void 0
			};
		},
		async execute(args, exec) {
			const base = requireServer(config, args.server);
			const server = args.shell && args.shell !== "auto" ? {
				...base,
				shell: args.shell
			} : base;
			const outcome = await pool.exec(server, args.command, {
				cwd: args.cwd,
				timeoutMs: resolveTimeout(config, args.timeoutMs),
				maxOutputBytes: config.maxOutputBytes,
				signal: exec.signal
			});
			return {
				server: base.id,
				exitCode: outcome.exitCode,
				signal: outcome.signal ?? "",
				stdout: outcome.stdout,
				stderr: outcome.stderr,
				durationMs: Math.round(outcome.durationMs),
				timedOut: outcome.timedOut,
				truncated: outcome.truncated
			};
		}
	}));
	ctx.tools.register(defineTool({
		name: "cloud_upload",
		description: "Upload a local file to a configured cloud server over SFTP. The remote path uses the server native syntax (e.g. C:/Users/Administrator/app.zip on Windows, /opt/app.zip on Linux).",
		parameters: {
			server: {
				type: "string",
				description: "Configured server id. Omit to use the defaultServer."
			},
			localPath: {
				type: "string",
				required: true,
				description: "Local file path on the machine running DSH."
			},
			remotePath: {
				type: "string",
				required: true,
				description: "Destination path on the remote server."
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					server: { type: "string" },
					localPath: { type: "string" },
					remotePath: { type: "string" },
					bytes: { type: "integer" }
				}
			},
			render: (_args, value) => [{
				type: "text",
				text: `Uploaded ${value.bytes} bytes to ${value.server}:${value.remotePath} (from ${value.localPath})`
			}]
		},
		async execute(args, exec) {
			const server = requireServer(config, args.server);
			const localPath = resolve(args.localPath);
			const bytes = await pool.upload(server, localPath, args.remotePath, exec.signal);
			return {
				server: server.id,
				localPath,
				remotePath: args.remotePath,
				bytes
			};
		}
	}));
	ctx.tools.register(defineTool({
		name: "cloud_download",
		description: "Download a file from a configured cloud server to the local machine over SFTP.",
		parameters: {
			server: {
				type: "string",
				description: "Configured server id. Omit to use the defaultServer."
			},
			remotePath: {
				type: "string",
				required: true,
				description: "Source path on the remote server."
			},
			localPath: {
				type: "string",
				required: true,
				description: "Destination path on the machine running DSH."
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					server: { type: "string" },
					remotePath: { type: "string" },
					localPath: { type: "string" },
					bytes: { type: "integer" }
				}
			},
			render: (_args, value) => [{
				type: "text",
				text: `Downloaded ${value.bytes} bytes from ${value.server}:${value.remotePath} to ${value.localPath}`
			}]
		},
		async execute(args, exec) {
			const server = requireServer(config, args.server);
			const localPath = resolve(args.localPath);
			const bytes = await pool.download(server, args.remotePath, localPath, exec.signal);
			return {
				server: server.id,
				remotePath: args.remotePath,
				localPath,
				bytes
			};
		}
	}));
	ctx.tools.register(defineTool({
		name: "cloud_write",
		description: "Write UTF-8 text to a file on a configured cloud server over SFTP, without creating a local temp file. Useful for writing scripts, config files or service definitions directly on the server.",
		parameters: {
			server: {
				type: "string",
				description: "Configured server id. Omit to use the defaultServer."
			},
			remotePath: {
				type: "string",
				required: true,
				description: "Destination file path on the remote server."
			},
			content: {
				type: "string",
				required: true,
				description: "Exact UTF-8 text to write."
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					server: { type: "string" },
					remotePath: { type: "string" },
					bytes: { type: "integer" }
				}
			},
			render: (_args, value) => [{
				type: "text",
				text: `Wrote ${value.bytes} bytes to ${value.server}:${value.remotePath}`
			}]
		},
		async execute(args, exec) {
			const server = requireServer(config, args.server);
			const bytes = await pool.writeText(server, args.remotePath, args.content, exec.signal);
			return {
				server: server.id,
				remotePath: args.remotePath,
				bytes
			};
		}
	}));
	ctx.tools.register(defineTool({
		name: "cloud_info",
		description: "Collect a system summary from a configured cloud server: hostname, OS version, CPU cores, memory, uptime and disk usage. Runs a read-only probe (PowerShell on Windows, coreutils on Linux) and returns structured fields plus the raw probe output.",
		parameters: { server: {
			type: "string",
			description: "Configured server id. Omit to use the defaultServer."
		} },
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					server: { type: "string" },
					os: { type: "string" },
					hostname: { type: "string" },
					osVersion: { type: "string" },
					cpuCores: { type: "integer" },
					memoryTotalMB: { type: "integer" },
					memoryFreeMB: { type: "integer" },
					uptimeSeconds: { type: "integer" },
					disks: {
						type: "array",
						items: DiskSchema
					},
					raw: { type: "string" }
				}
			},
			render: (_args, value) => {
				const disks = (value.disks ?? []).map((disk) => `${disk.mount} ${disk.freeMB}/${disk.totalMB} MB free`).join(", ");
				return [{
					type: "text",
					text: [
						`[${value.server ?? ""}] ${value.hostname ?? ""} · ${value.osVersion ?? ""}`,
						`CPU ${value.cpuCores ?? 0} cores · memory ${value.memoryFreeMB ?? 0}/${value.memoryTotalMB ?? 0} MB free · uptime ${Math.round((value.uptimeSeconds ?? 0) / 3600)} h`,
						disks ? `Disks: ${disks}` : "Disks: (none reported)"
					].join("\n")
				}];
			}
		},
		async execute(args, exec) {
			const server = requireServer(config, args.server);
			const isWindows = server.os === "windows";
			const outcome = await pool.exec(server, isWindows ? WINDOWS_INFO_SCRIPT : POSIX_INFO_SCRIPT, {
				timeoutMs: 3e4,
				maxOutputBytes: 32768,
				signal: exec.signal
			});
			const parsed = isWindows ? parseWindowsInfo(outcome.stdout) : parsePosixInfo(outcome.stdout);
			const text = (value) => typeof value === "string" ? value : "";
			const num = (value) => typeof value === "number" && Number.isFinite(value) ? Math.round(value) : 0;
			const disks = Array.isArray(parsed?.disks) ? parsed.disks.map((disk) => ({
				mount: text(disk.mount),
				totalMB: num(disk.totalMB),
				freeMB: num(disk.freeMB)
			})) : [];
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
				raw: truncateText(parsed ? outcome.stdout : `${outcome.stdout}${outcome.stderr ? `\n[stderr]\n${outcome.stderr}` : ""}`, 4096).text
			};
		}
	}));
}
// src/index.ts
const name = "dsh-plugin-cloud-server";
const inject = ["tools"];
/** Keep approval prompts readable even for long shell one-liners. */
const MAX_APPROVAL_PREVIEW = 240;
function preview(text) {
	const collapsed = text.replace(/\s+/g, " ").trim();
	return collapsed.length <= MAX_APPROVAL_PREVIEW ? collapsed : `${collapsed.slice(0, MAX_APPROVAL_PREVIEW)}...`;
}
/**
* Plugin entry point: own the SSH connection pool, register the `cloud_*` tools,
* and gate destructive `cloud_exec` calls behind a user approval.
*/
function apply(ctx, config) {
	const pool = new SshPool({ idleTimeoutMs: config.idleTimeoutMs });
	ctx.effect(() => pool.startSweeper());
	ctx.effect(() => () => {
		pool.closeAll();
	});
	registerTools(ctx, config, pool);
	if (config.approveDestructive) ctx.on("tools/pre-execute", async (exec, next) => {
		if (exec.name !== "cloud_exec") return next();
		const args = exec.arguments;
		const command = typeof args?.command === "string" ? args.command : "";
		const hit = findDestructive(command);
		if (!hit) return next();
		const target = typeof args?.server === "string" && args.server.length > 0 ? args.server : config.defaultServer ?? "the default server";
		const shown = preview(command);
		return {
			kind: "ask",
			reason: `cloud_exec matched destructive pattern "${hit}" on ${target}`,
			displayReason: {
				en: `Run a command matching "${hit}" on ${target}?\n\n${shown}`,
				zh: `确认在 ${target} 上执行危险命令（命中规则 ${hit}）？\n\n${shown}`
			}
		};
	});
}
export { Config, apply, inject, name };
