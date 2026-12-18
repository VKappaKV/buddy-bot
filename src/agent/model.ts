import { admitAi, AiPaused, stopAi } from '../ai/budget.ts';
import { openRouterCompletion } from '../ai/openrouter.ts';
import { isAgentModelId } from '../ai/routes.ts';
import type { ExecutionTrace } from '../execution-log.ts';
import type { Env } from '../runtime/env.ts';

const steps = { main: 'Buddy', executor: 'Executor', reviewer: 'Reviewer' } as const;

export type AgentModel = (
  role: keyof typeof steps,
  instructions: string,
  input: unknown,
  schema: Record<string, unknown>,
) => Promise<unknown>;

export function createAgentModel(env: Env, trace: ExecutionTrace, signal: AbortSignal): AgentModel {
  const { BUDDY_AGENT_MODEL: model, BUDDY_OPENROUTER_API_KEY: key } = env;
  const lowCost = env.BUDDY_AI_LIMITS !== undefined;
  return (role, instructions, input, schema) =>
    trace.measure(steps[role], async (step) => {
      if (!key || !model || !isAgentModelId(model)) throw new Error('Invalid Buddy model configuration');
      try {
        const {
          status,
          content,
          model: actual,
        } = await openRouterCompletion(
          key,
          { model, fallback_model: null, strategy: 'balanced' },
          { name: `buddy_${role}`, instructions, input, schema, maxTokens: 1024 },
          {
            signal,
            metrics: step,
            lowCost,
            boundInput: true,
            async beforeFetch() {
              if (!(await admitAi(env.DB, env))) throw new AiPaused();
            },
          },
        );
        if (status === 402 && lowCost) {
          await stopAi(env.DB, 'provider-credit');
          throw new AiPaused();
        }
        if (content !== undefined && actual === model) {
          const value: unknown = JSON.parse(content);
          if (value && typeof value === 'object' && !Array.isArray(value)) return value;
        }
      } catch (error) {
        if (error instanceof AiPaused) throw error;
        // Fetch and parser errors can include private inputs or provider content.
      }
      throw new Error('Buddy model unavailable');
    });
}
