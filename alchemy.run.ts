import * as Cloudflare from '@alchemy.run/cloudflare';
import { readFileSync } from 'node:fs';
import { parseAiBudget } from './src/ai/budget.ts';
import { isAgentModelId } from './src/ai/routes.ts';
import * as Alchemy from 'alchemy';
import { Config, Effect, Option, Redacted } from 'effect';

export default Alchemy.Stack(
  'BuddyPrototype',
  {
    providers: Cloudflare.providers(),
    // Keep Alchemy's operator-owned state local; this pilot has one operator.
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const context = yield* Alchemy.AlchemyContext;
    const stage = yield* Alchemy.Stage;
    const pilot = !context.dev && stage === 'buddy-pilot';
    const faults = !context.dev && stage === 'buddy-pilot-faults';
    const hosted = pilot || faults;
    if (!context.dev && !hosted) {
      return yield* Effect.die('Select alchemy dev, --stage buddy-pilot, or --stage buddy-pilot-faults.');
    }

    // Look up private, already-existing services only when configured for the hosted pilot.
    const diaryServices: Cloudflare.WorkerBindingProps = {};
    if (pilot) {
      for (const [setting, binding] of [
        ['BUDDY_DAILY_SUMMARIZER_WORKER', 'DAILY_SUMMARIZER'],
        ['BUDDY_DIARY_INTENT_WORKER', 'DIARY_INTENT_CLASSIFIER'],
      ] as const) {
        const configured = yield* Config.option(Config.String(setting));
        if (Option.isNone(configured) || !configured.value.trim()) continue;
        const name = configured.value.trim();
        if (name.length > 255 || !/^[A-Za-z0-9_][A-Za-z0-9_-]*$/u.test(name)) {
          return yield* Effect.die(`${setting} must be a Cloudflare Worker script name (up to 255 bytes).`);
        }
        diaryServices[binding] = Cloudflare.Worker.lookup({ name });
      }
    }

    const faultSetup = faults
      ? yield* Effect.gen(function* () {
          const mode = yield* Config.Literals(['unavailable', 'voice-quota', 'healthy'], 'BUDDY_FAULT_MODE');
          const token = yield* Config.Redacted('BUDDY_FAULT_TELEGRAM_BOT_TOKEN');
          const secret = yield* Config.Redacted('BUDDY_FAULT_TELEGRAM_WEBHOOK_SECRET');
          const owner = yield* Config.String('BUDDY_FAULT_TELEGRAM_USER');
          if (
            !Redacted.value(token).trim() ||
            !Redacted.value(secret).trim() ||
            !/^[1-9]\d*$/u.test(owner) ||
            !Number.isSafeInteger(Number(owner))
          ) {
            return yield* Effect.die('The fault stage requires its dedicated Telegram bot, secret and user.');
          }
          const provider = yield* Cloudflare.Worker('FaultProvider', {
            main: './src/pilot/fault/provider.ts',
            compatibility: { date: '2026-11-02' },
            workersDev: false,
            observability: { enabled: false },
            env: { PILOT_FAULT_MODE: mode },
          });
          return {
            mode,
            env: {
              TELEGRAM_BOT_TOKEN: token,
              TELEGRAM_WEBHOOK_SECRET: secret,
              TELEGRAM_USER: owner,
              PILOT_VOICE_TRANSCRIBER: provider,
              DAILY_SUMMARIZER: provider,
              DIARY_INTENT_CLASSIFIER: provider,
            },
          };
        })
      : undefined;

    const db = yield* Cloudflare.D1.Database('Diary', { migrations: './migrations' });
    const voiceQueue = hosted ? yield* Cloudflare.Queues.Queue('VoiceJobs') : undefined;
    const voiceDeadLetterQueue = hosted ? yield* Cloudflare.Queues.Queue('VoiceJobDeadLetters') : undefined;
    const sttAccountId = yield* Config.option(Config.String('BUDDY_STT_ACCOUNT_ID'));
    const sttToken = yield* Config.option(Config.Redacted('BUDDY_STT_API_TOKEN'));
    const stt: Cloudflare.WorkerBindingProps =
      Option.isSome(sttAccountId) && Option.isSome(sttToken)
        ? { BUDDY_STT_ACCOUNT_ID: sttAccountId.value, BUDDY_STT_API_TOKEN: sttToken.value }
        : {};
    const diary: Cloudflare.WorkerBindingProps = {};
    if (!faults) {
      const enabled = yield* Config.Boolean('BUDDY_AI_ENABLED').pipe(Config.withDefault(true));
      const limits = yield* Config.option(Config.String('BUDDY_AI_LIMITS'));
      const configured = Option.getOrElse(limits, () => '').trim();
      const budget = configured || (pilot ? '15/40/600' : '');
      if (budget && !parseAiBudget(budget))
        return yield* Effect.die(
          'BUDDY_AI_LIMITS must be expected/daily/monthly with 0 < expected < daily <= monthly.',
        );
      diary.BUDDY_AI_ENABLED = enabled;
      if (budget) diary.BUDDY_AI_LIMITS = budget;
    }
    for (const name of faults ? [] : ['BUDDY_OPENROUTER_API_KEY', 'BUDDY_AI_ADMIN_PASSWORD']) {
      const setting = yield* Config.option(Config.Redacted(name));
      if (Option.isNone(setting) || !Redacted.value(setting.value).trim()) continue;
      if (
        name === 'BUDDY_AI_ADMIN_PASSWORD' &&
        !/^[A-Za-z0-9_-]{32,128}$/u.test(Redacted.value(setting.value))
      )
        return yield* Effect.die('BUDDY_AI_ADMIN_PASSWORD must contain 32–128 URL-safe characters.');
      diary[name] = setting.value;
    }
    if (!faults) {
      const model = yield* Config.String('BUDDY_AGENT_MODEL').pipe(Config.withDefault(''));
      if (model.trim()) {
        if (!isAgentModelId(model.trim()) || !diary.BUDDY_OPENROUTER_API_KEY)
          return yield* Effect.die('Buddy beta requires a provider/model ID and an OpenRouter key.');
        diary.BUDDY_AGENT_MODEL = model.trim();
        diary.BUDDY_AGENT_SOUL = readFileSync('./src/agent/Soul.md', 'utf8');
        diary.BUDDY_AGENT_MEMORY = readFileSync('./src/agent/Memory.md', 'utf8');
      }
    }
    for (const name of ['BUDDY_DIARY_TIME_ZONE', 'BUDDY_BRIEFING_MORNING', 'BUDDY_BRIEFING_EVENING']) {
      const value = yield* Config.option(Config.String(name));
      if (Option.isSome(value) && value.value.trim()) diary[name] = value.value.trim();
    }
    const integrations: Cloudflare.WorkerBindingProps = {};
    for (const name of [
      'BUDDY_INTEGRATIONS_ORIGIN',
      'BUDDY_TELEGRAM_MINI_APP',
      'BUDDY_GITHUB_CLIENT_ID',
      'BUDDY_GITHUB_APP_SLUG',
      'BUDDY_LINEAR_CLIENT_ID',
    ]) {
      const value = yield* Config.option(Config.String(name));
      if (Option.isSome(value) && value.value.trim()) integrations[name] = value.value.trim();
    }
    for (const name of [
      'BUDDY_INTEGRATION_GRANT_KEY',
      'BUDDY_GITHUB_CLIENT_SECRET',
      'BUDDY_LINEAR_CLIENT_SECRET',
      'BUDDY_GITHUB_WEBHOOK_SECRET',
      'BUDDY_LINEAR_WEBHOOK_SECRET',
    ]) {
      const value = yield* Config.option(Config.Redacted(name));
      if (Option.isSome(value) && Redacted.value(value.value).trim()) integrations[name] = value.value;
    }
    const mockPort = yield* Config.option(Config.Port('BUDDY_TEST_TELEGRAM_PORT'));
    const phoneTest = yield* Config.Boolean('BUDDY_TELEGRAM_PHONE_TEST').pipe(Config.withDefault(false));
    if (phoneTest && Option.isSome(mockPort)) {
      return yield* Effect.die('Choose either the Telegram phone test or the simulated Telegram API.');
    }
    const telegram: Cloudflare.WorkerBindingProps = pilot
      ? yield* Effect.gen(function* () {
          if (Option.isSome(mockPort)) {
            return yield* Effect.die('The buddy-pilot stage cannot use the simulated Telegram API.');
          }
          const botToken = yield* Config.option(Config.Redacted('TELEGRAM_BOT_TOKEN'));
          const tokenAlias = yield* Config.option(Config.Redacted('TELEGRAM_TOKEN'));
          const token = Option.match(botToken, {
            onNone: () => tokenAlias,
            onSome: (preferred) => (Redacted.value(preferred).trim() ? botToken : tokenAlias),
          });
          const webhookSecret = yield* Config.Redacted('TELEGRAM_WEBHOOK_SECRET');
          const pairCode = yield* Config.Redacted('TELEGRAM_PAIR_CODE');
          if (
            Option.isNone(token) ||
            !Redacted.value(token.value).trim() ||
            !Redacted.value(webhookSecret).trim() ||
            !Redacted.value(pairCode).trim()
          ) {
            return yield* Effect.die(
              'buddy-pilot requires nonempty Telegram bot token, webhook secret, and pair code.',
            );
          }
          return {
            TELEGRAM_BOT_TOKEN: token.value,
            TELEGRAM_WEBHOOK_SECRET: webhookSecret,
            TELEGRAM_PAIR_CODE: pairCode,
          };
        })
      : Option.match(mockPort, {
          onNone: (): Cloudflare.WorkerBindingProps => {
            if (!phoneTest) return {};
            return {
              TELEGRAM_TOKEN: Config.Redacted('TELEGRAM_BOT_TOKEN').pipe(
                Config.orElse(() => Config.Redacted('TELEGRAM_TOKEN')),
              ),
              TELEGRAM_WEBHOOK_SECRET: Config.Redacted('TELEGRAM_WEBHOOK_SECRET'),
              TELEGRAM_PAIR_CODE: Config.Redacted('TELEGRAM_PAIR_CODE'),
            };
          },
          onSome: (port) => ({
            TELEGRAM_API_URL: 'http://127.0.0.1:' + port,
            TELEGRAM_TOKEN: '12345:fake',
            TELEGRAM_WEBHOOK_SECRET: 'local-alchemy-test',
            TELEGRAM_USER: '2718',
          }),
        });
    const worker = yield* Cloudflare.Worker('Webhook', {
      main: './src/worker.ts',
      compatibility: { date: '2026-11-02', flags: ['nodejs_compat'] },
      dev: { host: '127.0.0.1', port: 8878, strictPort: true },
      ...(hosted ? { crons: ['* * * * *'] } : {}),
      ...(faultSetup
        ? { name: 'buddy-pilot-faults-webhook', version: { message: `T21 · ${faultSetup.mode}` } }
        : {}),
      // OAuth callback URLs carry one-use credentials in the query.
      observability: {
        enabled: true,
        redactQueryString: true,
        logs: { enabled: true, invocationLogs: false },
        traces: { enabled: false },
      },
      env: {
        DB: db,
        ...diary,
        ...(faultSetup?.env ?? { ...stt, ...telegram, ...integrations }),
        ...diaryServices,
        ...(voiceQueue ? { VOICE_QUEUE: voiceQueue } : {}),
      },
    });

    if (voiceQueue && voiceDeadLetterQueue) {
      yield* Cloudflare.Queues.Consumer('VoiceQueueConsumer', {
        queueId: voiceQueue.queueId,
        scriptName: worker.workerName,
        deadLetterQueue: voiceDeadLetterQueue.queueName,
        settings: {
          // A job may download and transcribe up to 1 MiB of audio. Keep each
          // invocation isolated and avoid concurrent CPU-heavy transcriptions.
          batchSize: 1,
          maxConcurrency: 1,
          maxRetries: 3,
          maxWaitTimeMs: 1_000,
          retryDelay: 30,
        },
      });
    }

    return { url: worker.url };
  }),
);
