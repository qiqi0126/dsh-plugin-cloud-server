import type { Context } from '@deepseek-ai/cordis'
import type { PreToolDecision } from '@deepseek-ai/dsh-tools'

import { Config } from './config'
import type { Config as ConfigShape } from './config'
import { findDestructive } from './command'
import { SshPool } from './ssh'
import { registerTools } from './tools'

export const name = 'dsh-plugin-cloud-server'
export const inject = ['tools']

// Re-export the schema so the loader can validate this plugin's config.
export { Config }

/** Keep approval prompts readable even for long shell one-liners. */
const MAX_APPROVAL_PREVIEW = 240

function preview(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim()
  return collapsed.length <= MAX_APPROVAL_PREVIEW
    ? collapsed
    : `${collapsed.slice(0, MAX_APPROVAL_PREVIEW)}...`
}

/**
 * Plugin entry point: own the SSH connection pool, register the `cloud_*` tools,
 * and gate destructive `cloud_exec` calls behind a user approval.
 */
export function apply(ctx: Context, config: ConfigShape): void {
  const pool = new SshPool({ idleTimeoutMs: config.idleTimeoutMs })

  // Every registration is an effect so hot reload / unload releases the pool.
  ctx.effect(() => pool.startSweeper())
  ctx.effect(() => () => { void pool.closeAll() })

  registerTools(ctx, config, pool)

  if (config.approveDestructive) {
    ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
      if (exec.name !== 'cloud_exec') return next()
      const args = exec.arguments as { command?: unknown; server?: unknown } | undefined
      const command = typeof args?.command === 'string' ? args.command : ''
      const hit = findDestructive(command)
      if (!hit) return next()
      const target = typeof args?.server === 'string' && args.server.length > 0
        ? args.server
        : (config.defaultServer ?? 'the default server')
      const shown = preview(command)
      return {
        kind: 'ask',
        reason: `cloud_exec matched destructive pattern "${hit}" on ${target}`,
        displayReason: {
          en: `Run a command matching "${hit}" on ${target}?\n\n${shown}`,
          zh: `确认在 ${target} 上执行危险命令（命中规则 ${hit}）？\n\n${shown}`,
        },
      }
    })
  }
}
