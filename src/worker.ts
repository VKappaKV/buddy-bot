import { handleRequest } from './runtime/ingress.ts';
import { handleScheduled } from './runtime/scheduling.ts';
import { handleVoiceQueue } from './voice/runtime.ts';
import type { Env } from './runtime/env.ts';

export default {
  fetch: handleRequest,
  scheduled: handleScheduled,
  async queue(batch, env, ctx?: ExecutionContext) {
    try {
      await handleVoiceQueue(batch, env, ctx);
    } catch {
      throw new Error('Buddy voice queue setup failed');
    }
  },
} satisfies ExportedHandler<Env>;
