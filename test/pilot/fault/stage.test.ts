import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigProvider, Effect, Redacted } from 'effect';

const harness = vi.hoisted(() => ({
  calls: [] as any[],
  provider: null as any,
  lookups: [] as any[],
  existingWorker: { workerName: 'daily-summarizer-existing' } as any,
}));

vi.mock('alchemy', async () => {
  const actual = await vi.importActual<typeof import('alchemy')>('alchemy');
  return { ...actual, Stack: (_name: string, _options: unknown, program: unknown) => program };
});

vi.mock('@alchemy.run/cloudflare', () => {
  const resource = (kind: string) => (name: string, props: Record<string, any>) => {
    harness.calls.push({ kind, name, props });
    if (kind === 'Worker' && name === 'FaultProvider') {
      harness.provider = { workerName: 'fault-provider' };
      return Effect.succeed(harness.provider);
    }
    if (kind === 'Worker')
      return Effect.succeed({ url: 'https://offline.invalid', workerName: 'pilot-worker' });
    if (kind === 'D1.Database') return Effect.succeed({ databaseId: 'offline-db' });
    if (kind === 'Queues.Queue') return Effect.succeed({ queueId: `${name}-id`, queueName: `${name}-name` });
    return Effect.void;
  };
  const Worker = resource('Worker');
  Object.assign(Worker, {
    lookup: (input: { name: string }) => {
      harness.lookups.push(input);
      return harness.existingWorker;
    },
  });
  return {
    providers: () => ({}),
    Worker,
    D1: { Database: resource('D1.Database') },
    Queues: {
      Queue: resource('Queues.Queue'),
      Consumer: resource('Queues.Consumer'),
    },
  };
});

import stack from '../../../alchemy.run.ts';
import { AlchemyContext } from 'alchemy/AlchemyContext';
import { Stage } from 'alchemy/Stage';

const secrets = {
  BUDDY_FAULT_MODE: 'voice-quota',
  BUDDY_FAULT_TELEGRAM_BOT_TOKEN: 'offline-fault-token',
  BUDDY_FAULT_TELEGRAM_WEBHOOK_SECRET: 'offline-fault-secret',
  BUDDY_FAULT_TELEGRAM_USER: '2718',
  TELEGRAM_BOT_TOKEN: 'offline-pilot-token',
  TELEGRAM_WEBHOOK_SECRET: 'offline-pilot-secret',
  TELEGRAM_PAIR_CODE: 'offline-pilot-pair',
  BUDDY_STT_ACCOUNT_ID: 'offline-account',
  BUDDY_STT_API_TOKEN: 'offline-stt-token',
  BUDDY_INTEGRATIONS_ORIGIN: 'https://integration.invalid',
  BUDDY_INTEGRATION_GRANT_KEY: 'offline-grant-key',
};

const runStage = (stage: string, config: Record<string, string> = secrets, dev = false) => {
  const program = stack as Effect.Effect<unknown, unknown, AlchemyContext | Stage>;
  return Effect.runPromiseExit(
    Effect.provideService(program, AlchemyContext, {
      dev,
      dotAlchemy: '.alchemy',
      updateStateStore: false,
      adopt: false,
    }).pipe(
      Effect.provideService(Stage, stage),
      Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown(config)),
    ),
  );
};

const resources = () => harness.calls;
const worker = () => resources().find((call) => call.kind === 'Worker' && call.name === 'Webhook')!;

afterEach(() => {
  harness.calls.length = 0;
  harness.lookups.length = 0;
});

describe('hosted pilot stage wiring', () => {
  it.each(['buddy-pilot', 'buddy-pilot-faults'])(
    'redacts callback queries in %s observability',
    async (stage) => {
      expect((await runStage(stage))._tag).toBe('Success');
      expect(worker().props.observability).toMatchObject({
        enabled: true,
        redactQueryString: true,
        logs: { enabled: true, invocationLogs: false },
        traces: { enabled: false },
      });
    },
  );

  it('gives buddy-pilot-faults a private provider and isolated grants', async () => {
    await runStage('buddy-pilot-faults');
    const fault = resources().find((call) => call.kind === 'Worker' && call.name === 'FaultProvider');
    expect(fault?.props.workersDev).toBe(false);
    expect(fault?.props.env).toEqual({ PILOT_FAULT_MODE: 'voice-quota' });
    expect(worker().props.name).toBe('buddy-pilot-faults-webhook');
    expect(worker().props.version.message).toBe('T21 · voice-quota');
    expect(worker().props.env.PILOT_VOICE_TRANSCRIBER).toBe(harness.provider);
    expect(worker().props.env.DAILY_SUMMARIZER).toBe(harness.provider);
    expect(worker().props.env.DIARY_INTENT_CLASSIFIER).toBe(harness.provider);
    expect(worker().props.env).toMatchObject({
      TELEGRAM_BOT_TOKEN: expect.anything(),
      TELEGRAM_WEBHOOK_SECRET: expect.anything(),
      TELEGRAM_USER: '2718',
      DB: { databaseId: 'offline-db' },
      VOICE_QUEUE: { queueId: 'VoiceJobs-id' },
    });
    expect(Redacted.value(worker().props.env.TELEGRAM_BOT_TOKEN)).toBe('offline-fault-token');
    expect(Redacted.value(worker().props.env.TELEGRAM_WEBHOOK_SECRET)).toBe('offline-fault-secret');
    for (const key of [
      'TELEGRAM_PAIR_CODE',
      'BUDDY_STT_ACCOUNT_ID',
      'BUDDY_STT_API_TOKEN',
      'BUDDY_INTEGRATIONS_ORIGIN',
      'BUDDY_INTEGRATION_GRANT_KEY',
    ]) {
      expect(worker().props.env).not.toHaveProperty(key);
    }
    expect(worker().props.crons).toEqual(['* * * * *']);
    expect(resources().map((call) => call.name)).toEqual(
      expect.arrayContaining(['VoiceJobs', 'VoiceJobDeadLetters', 'VoiceQueueConsumer']),
    );
  });

  it('keeps buddy-pilot on its normal Telegram and optional STT bindings', async () => {
    await runStage('buddy-pilot');
    expect(resources().some((call) => call.name === 'FaultProvider')).toBe(false);
    expect(worker().props.env).toMatchObject({
      TELEGRAM_BOT_TOKEN: expect.anything(),
      TELEGRAM_WEBHOOK_SECRET: expect.anything(),
      TELEGRAM_PAIR_CODE: expect.anything(),
      BUDDY_STT_ACCOUNT_ID: 'offline-account',
    });
    expect(Redacted.value(worker().props.env.TELEGRAM_BOT_TOKEN)).toBe('offline-pilot-token');
    expect(Redacted.value(worker().props.env.BUDDY_STT_API_TOKEN)).toBe('offline-stt-token');
    expect(worker().props.env.PILOT_VOICE_TRANSCRIBER).toBeUndefined();
    expect(worker().props.env.DAILY_SUMMARIZER).toBeUndefined();
    expect(worker().props.env.DIARY_INTENT_CLASSIFIER).toBeUndefined();
  });

  it('binds the configured private diary services on buddy-pilot', async () => {
    const name = `private-summary-${'x'.repeat(64)}`;
    const classifier = 'private-diary-intent';
    const exit = await runStage('buddy-pilot', {
      ...secrets,
      BUDDY_DAILY_SUMMARIZER_WORKER: `  ${name}  `,
      BUDDY_DIARY_INTENT_WORKER: `  ${classifier}  `,
    });
    expect(exit._tag).toBe('Success');
    expect(harness.lookups).toEqual([{ name }, { name: classifier }]);
    expect(worker().props.env.DAILY_SUMMARIZER).toBe(harness.existingWorker);
    expect(worker().props.env.DIARY_INTENT_CLASSIFIER).toBe(harness.existingWorker);
    expect(worker().props.env.PILOT_VOICE_TRANSCRIBER).toBeUndefined();
    expect(resources().some((call) => call.name === 'FaultProvider')).toBe(false);
  });

  it('leaves whitespace-only summarizer configuration unbound', async () => {
    await runStage('buddy-pilot', { ...secrets, BUDDY_DAILY_SUMMARIZER_WORKER: '  \t ' });
    expect(harness.lookups).toEqual([]);
    expect(worker().props.env.DAILY_SUMMARIZER).toBeUndefined();
  });

  it('keeps pilot service lookups out of faults and local development', async () => {
    const configuredSecrets = {
      ...secrets,
      BUDDY_DAILY_SUMMARIZER_WORKER: 'daily-summarizer-prod',
      BUDDY_DIARY_INTENT_WORKER: 'diary-intent-prod',
    };
    await runStage('buddy-pilot-faults', configuredSecrets);
    expect(harness.lookups).toEqual([]);
    expect(worker().props.env.DAILY_SUMMARIZER).toBe(harness.provider);
    expect(worker().props.env.PILOT_VOICE_TRANSCRIBER).toBe(harness.provider);
    expect(worker().props.env.DIARY_INTENT_CLASSIFIER).toBe(harness.provider);

    harness.calls.length = 0;
    await runStage('local', configuredSecrets, true);
    expect(harness.lookups).toEqual([]);
    expect(worker().props.env).not.toHaveProperty('DAILY_SUMMARIZER');
    expect(worker().props.env).not.toHaveProperty('PILOT_VOICE_TRANSCRIBER');
    expect(worker().props.env).not.toHaveProperty('DIARY_INTENT_CLASSIFIER');
  });

  it.each(['https://summary.example/daily', 'nested/worker', '-worker', 'x'.repeat(256)])(
    'rejects malformed summarizer name %s before looking up or creating resources',
    async (name) => {
      const exit = await runStage('buddy-pilot', { ...secrets, BUDDY_DAILY_SUMMARIZER_WORKER: name });
      expect(exit._tag).toBe('Failure');
      expect(harness.lookups).toEqual([]);
      expect(resources()).toEqual([]);
    },
  );

  it('rejects unknown hosted stages before creating resources', async () => {
    const exit = await runStage('unexpected-stage');
    expect(exit._tag).toBe('Failure');
    expect(resources()).toEqual([]);
  });
});
