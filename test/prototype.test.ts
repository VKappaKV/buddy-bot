import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempDisposable } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath, URL, URLSearchParams } from 'node:url';
import { build } from 'esbuild';
import { Miniflare, type MiniflareOptions, type Request } from 'miniflare';
import { afterAll, beforeAll, describe, test, vi } from 'vitest';
import { createDailyNoteStore } from '../src/daily/note/store.ts';
import { decodeExecutions, executionsPath } from '../src/executions.ts';
import { d1MigrationStatements } from './d1-fixture.ts';

const telegramUser = {
  id: 2718,
  is_bot: false,
  first_name: 'Tester',
  username: 'local_tester',
};
const botUser = { id: 12345, is_bot: true, first_name: 'Buddy', username: 'buddy_test_bot' };
const linearUserId = 'c137e685-9726-4dcf-854b-b05b8f754f88';
const linearTeamId = '0da0d46a-6b65-46a1-a536-fe97e029f3b2';
const otherLinearUserId = '32f181a3-4f82-42bf-a310-c16f01af0013';
const otherLinearTeamId = 'a7ced50f-1f39-4c06-b193-59451892e057';
const whatsappUser = '15550100001';
const telegramSecret = 'local-telegram-test-secret';
const whatsappSecret = 'local-whatsapp-test-secret';
const whatsappVerify = 'local-whatsapp-verification';
const telegramPair = 'buddy-local-telegram-pair';
const whatsappPair = 'buddy-local-whatsapp-pair';
const audio = Buffer.from('OggS local test fixture');
const transcript = 'Oggi ho aggiornato il diario.';
const sttAccountId = 'a'.repeat(32);
const migrations = await d1MigrationStatements();

async function migrate(runtime: Miniflare, worker?: string) {
  const db = await runtime.getD1Database('DB', worker);
  for (const statement of migrations) await db.prepare(statement).run();
  return db;
}

type Channel = 'telegram' | 'whatsapp';
type DiaryRow = {
  channel: Channel;
  message_id: string;
  owner: string;
  text: string;
  sent_at: number | null;
  local_day: string | null;
  audio_key: string | null;
  audio_bytes: number | null;
  receipt: 'pending' | 'sending' | 'sent' | 'unknown';
};

type TelegramReply = { chat_id: string | number; text: string; reply_parameters?: { message_id: number } };
type WhatsAppReply = { to: string; text: { body: string }; context?: { message_id: string } };

function telegram(
  id: number,
  text: string | null,
  owner = telegramUser,
  options: {
    date?: number;
    chatType?: 'private' | 'group' | 'supergroup';
    entities?: object[];
    caption?: string;
    replyTo?: object;
    fileSize?: number;
    fileId?: string;
  } = {},
) {
  return {
    update_id: id + 1000,
    message: {
      message_id: id,
      date: options.date ?? 1795431600,
      from: owner,
      chat: { id: owner.id, type: options.chatType ?? 'private', first_name: owner.first_name },
      ...(options.replyTo ? { reply_to_message: options.replyTo } : {}),
      ...(text === null
        ? {
            voice: {
              file_id: options.fileId ?? 'telegram-voice',
              file_unique_id: 'telegram-audio-id',
              duration: 1,
              mime_type: 'audio/ogg',
              file_size: options.fileSize ?? audio.length,
            },
            ...(options.caption ? { caption: options.caption } : {}),
          }
        : { text, ...(options.entities ? { entities: options.entities } : {}) }),
    },
  };
}

function whatsappMessage(id: number, text: string | null, owner: string) {
  return {
    id: 'wamid.' + id,
    timestamp: '1795431600',
    from: owner,
    ...(text === null
      ? { type: 'audio', audio: { id: 'whatsapp-voice', mime_type: 'audio/ogg', voice: true } }
      : { type: 'text', text: { body: text } }),
  };
}

function whatsapp(id: number, text: string | null, owner = whatsappUser) {
  return whatsappBatch([whatsappMessage(id, text, owner)], owner);
}

function whatsappBatch(messages: ReturnType<typeof whatsappMessage>[], owner = whatsappUser) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'fake-business',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '15550100100', phone_number_id: '9001' },
              contacts: [{ wa_id: owner, profile: { name: 'Tester' } }],
              messages,
            },
          },
        ],
      },
    ],
  };
}

function deliver(runtime: Miniflare, channel: Channel, event: object, signed = true) {
  const body = JSON.stringify(event);
  const authentication: Record<string, string> =
    channel === 'telegram'
      ? { 'x-telegram-bot-api-secret-token': signed ? telegramSecret : 'wrong' }
      : {
          'x-hub-signature-256':
            'sha256=' +
            createHmac('sha256', signed ? whatsappSecret : 'wrong')
              .update(body)
              .digest('hex'),
        };
  return runtime.dispatchFetch('http://localhost/webhooks/' + channel, {
    method: 'POST',
    body,
    headers: { 'content-type': 'application/json', ...authentication },
  });
}

async function expectDelivery(
  runtime: Miniflare,
  channel: Channel,
  event: object,
  status = 200,
  signed = true,
) {
  assert.equal((await deliver(runtime, channel, event, signed)).status, status);
}

describe('Chat SDK 4.45.0 su Cloudflare Workers locale', { concurrent: false, shuffle: false }, () => {
  const confirmations: { channel: Channel; id: string }[] = [];
  const commandReplies: string[] = [];
  const fakeErrors: unknown[] = [];
  let failMedia = false;
  let failConfirmation = false;
  let failTranscription = false;
  let failVoiceCapacity = false;
  let failQueuedVoiceQuota = false;
  let failQueuedTranscriptionOnce = false;
  let invalidTelegramFileId: string | null = null;
  const telegramFileLookups: string[] = [];
  const telegramReplyParameters: (number | undefined)[] = [];
  let queuedVoiceConfirmationId: string | null = null;
  let transcriptionRequests = 0;
  let storage: Awaited<ReturnType<typeof mkdtempDisposable>>;
  let options: MiniflareOptions;
  let runtime: Miniflare;
  let database: Awaited<ReturnType<Miniflare['getD1Database']>>;

  beforeAll(async () => {
    storage = await mkdtempDisposable(join(tmpdir(), 'buddy-chat-'));
    const bundle = await build({
      entryPoints: [fileURLToPath(new URL('../src/worker.ts', import.meta.url))],
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      target: 'es2022',
      write: false,
      mainFields: ['module', 'main'],
      conditions: ['workerd', 'node'],
      plugins: [
        {
          name: 'workers-node-imports',
          setup(builder) {
            builder.onResolve({ filter: /^[^./]/ }, (args) => {
              if (isBuiltin(args.path)) {
                const path = args.path.startsWith('node:') ? args.path : 'node:' + args.path;
                return { path, external: true };
              }
            });
          },
        },
      ],
    });

    options = {
      host: '127.0.0.1',
      modules: true,
      script: bundle.outputFiles[0].text,
      compatibilityDate: '2026-07-30',
      compatibilityFlags: ['nodejs_compat'],
      unsafeTriggerHandlers: true,
      d1Databases: { DB: 'buddy-prototype' },
      d1Persist: join(storage.path, 'd1'),
      bindings: {
        BUDDY_AI_ADMIN_PASSWORD: 'prototype-ai-admin-test-password',
        BUDDY_INTEGRATIONS_ORIGIN: 'https://buddy.test',
        BUDDY_TELEGRAM_MINI_APP: 'buddy_test_bot/connect',
        BUDDY_INTEGRATION_GRANT_KEY: Buffer.alloc(32, 7).toString('base64url'),
        BUDDY_LINEAR_CLIENT_ID: 'test-linear-client',
        BUDDY_LINEAR_WEBHOOK_SECRET: 'prototype-linear-webhook',
        BUDDY_STT_ACCOUNT_ID: sttAccountId,
        BUDDY_STT_API_TOKEN: 'local-stt-test-token',
        TELEGRAM_PAIR_CODE: telegramPair,
        WHATSAPP_PAIR_CODE: whatsappPair,
        TELEGRAM_TOKEN: '12345:fake',
        TELEGRAM_API_URL: 'https://telegram.test',
        WHATSAPP_ACCESS_TOKEN: 'fake',
        WHATSAPP_PHONE_NUMBER_ID: '9001',
        WHATSAPP_API_URL: 'https://whatsapp.test',
        TELEGRAM_WEBHOOK_SECRET: telegramSecret,
        WHATSAPP_APP_SECRET: whatsappSecret,
        WHATSAPP_VERIFY_TOKEN: whatsappVerify,
      },
      async outboundService(request: Request, runtime: Miniflare) {
        const { hostname, pathname } = new URL(request.url);
        try {
          if (hostname === 'api.linear.app' && pathname === '/oauth/token') {
            assert.equal(request.method, 'POST');
            const body = new URLSearchParams(await request.text());
            assert.equal(body.get('grant_type'), 'authorization_code');
            assert.equal(body.get('redirect_uri'), 'https://buddy.test/integrazioni/callback/linear');
            assert.equal(body.get('code'), 'prototype-oauth-code');
            assert.match(body.get('code_verifier') ?? '', /^[A-Za-z0-9_-]{43}$/u);
            return Response.json({
              access_token: 'prototype-access',
              refresh_token: 'prototype-refresh',
              expires_in: 3600,
              scope: 'read',
            });
          }
          if (hostname === 'api.linear.app' && pathname === '/graphql') {
            assert.equal(request.headers.get('authorization'), 'Bearer prototype-access');
            const { query } = (await request.json()) as { query: string };
            if (query.includes('EvidenceIssues')) {
              return Response.json({
                data: {
                  issues: {
                    nodes: [
                      {
                        id: '75c71d22-1a66-49d2-b4d8-852ab7f95d55',
                        identifier: 'PT-4',
                        updatedAt: new Date(Date.now() - 3_000).toISOString(),
                        team: { id: linearTeamId },
                        project: null,
                      },
                    ],
                    pageInfo: { hasNextPage: false, endCursor: null },
                  },
                },
              });
            }
            if (query.includes('LinearOAuthTeams'))
              return Response.json({
                data: {
                  teams: {
                    nodes: [{ id: linearTeamId, name: 'Team Prototype' }],
                    pageInfo: { hasNextPage: false, endCursor: null },
                  },
                },
              });
            assert.match(query, /viewer\s*\{/u);
            return Response.json({ data: { viewer: { id: linearUserId, name: 'Ada Prototype' } } });
          }
          if (hostname === 'api.cloudflare.com') {
            assert.equal(
              pathname,
              `/client/v4/accounts/${sttAccountId}/ai/run/@cf/openai/whisper-large-v3-turbo`,
            );
            assert.equal(request.method, 'POST');
            assert.equal(request.headers.get('authorization'), 'Bearer local-stt-test-token');
            assert.deepEqual(await request.json(), { audio: audio.toString('base64'), task: 'transcribe' });
            transcriptionRequests++;
            if (failQueuedTranscriptionOnce) {
              failQueuedTranscriptionOnce = false;
              return Response.json({ success: false }, { status: 503 });
            }
            if (failTranscription) return Response.json({ success: false }, { status: 503 });
            if (failVoiceCapacity) return Response.json({ errors: [{ code: 3040 }] }, { status: 429 });
            if (failQueuedVoiceQuota) return Response.json({ errors: [{ code: 3036 }] }, { status: 429 });
            return Response.json({ success: true, result: { text: ` ${transcript} ` } });
          }
          if (hostname === 'telegram.test') {
            if (pathname.endsWith('/getMe')) return Response.json({ ok: true, result: botUser });
            if (pathname.endsWith('/sendChatAction')) {
              const input = (await request.json()) as { action?: string };
              assert.equal(input.action, 'typing');
              return Response.json({ ok: true, result: true });
            }
            if (pathname.endsWith('/getFile')) {
              const fileId = new URL(request.url).searchParams.get('file_id') ?? '';
              telegramFileLookups.push(fileId);
              if (invalidTelegramFileId === fileId)
                return Response.json(
                  { ok: false, error_code: 400, description: 'Bad Request: invalid file_id' },
                  { status: 400 },
                );
              return Response.json({
                ok: true,
                result: { file_id: 'telegram-voice', file_path: 'voice/probe.ogg' },
              });
            }
            if (pathname.endsWith('/voice/probe.ogg')) {
              await setTimeout(30);
              return failMedia
                ? new Response(null, { status: 503 })
                : new Response(audio, { headers: { 'content-type': 'audio/ogg' } });
            }
            if (pathname.endsWith('/sendMessage')) {
              const input = (await request.json()) as TelegramReply;
              telegramReplyParameters.push(input.reply_parameters?.message_id);
              assert.ok(['2718', '987'].includes(String(input.chat_id)));
              if (input.text === 'Canale di test collegato.') {
                await verifyPairing(runtime, 'telegram', String(telegramUser.id));
              } else if (input.text === 'Annotazione salvata.') {
                assert.ok(input.reply_parameters, 'Telegram must reply to the original message');
                if (queuedVoiceConfirmationId)
                  assert.equal(
                    input.reply_parameters.message_id,
                    Number(queuedVoiceConfirmationId.split(':').at(-1)),
                  );
                await verifyAtConfirmation(
                  runtime,
                  'telegram',
                  queuedVoiceConfirmationId ?? telegramUser.id + ':' + input.reply_parameters.message_id,
                  input.text,
                );
                queuedVoiceConfirmationId = null;
              } else commandReplies.push(input.text);
              if (failConfirmation)
                return Response.json({ ok: false, description: 'Simulated outage' }, { status: 502 });
              return Response.json({
                ok: true,
                result: {
                  message_id: 10_000 + confirmations.length,
                  date: 1795431600,
                  from: botUser,
                  text: input.text,
                  chat: {
                    id: input.chat_id,
                    type: 'private',
                    first_name:
                      String(input.chat_id) === String(telegramUser.id) ? telegramUser.first_name : 'Other',
                  },
                },
              });
            }
          }
          if (hostname === 'whatsapp.test') {
            if (pathname.endsWith('/whatsapp-voice'))
              return Response.json({ url: 'https://whatsapp.test/media/probe.ogg' });
            if (pathname === '/media/probe.ogg') {
              await setTimeout(30);
              return failMedia
                ? new Response(null, { status: 503 })
                : new Response(audio, { headers: { 'content-type': 'audio/ogg' } });
            }
            if (pathname.endsWith('/9001/messages')) {
              const input = (await request.json()) as WhatsAppReply;
              assert.equal(input.to, whatsappUser);
              if (input.text.body === 'Canale di test collegato.') {
                await verifyPairing(runtime, 'whatsapp', whatsappUser);
              } else {
                assert.ok(input.context, 'WhatsApp must reply to the original message');
                await verifyAtConfirmation(runtime, 'whatsapp', input.context.message_id, input.text.body);
              }
              return Response.json({
                messaging_product: 'whatsapp',
                messages: [{ id: 'wamid.reply-' + confirmations.length }],
              });
            }
          }
          assert.fail('Unexpected fake API request: ' + hostname + pathname);
        } catch (error) {
          fakeErrors.push(error);
          return new Response(null, { status: 500 });
        }
      },
    };

    runtime = new Miniflare(options);
    database = await migrate(runtime);
  }, 60_000);

  afterAll(async () => {
    try {
      await runtime?.dispose();
    } finally {
      await storage?.remove();
    }
  });

  const executionsUrl = 'https://buddy.test' + executionsPath;
  const adminHeaders = { authorization: 'Basic ' + btoa('admin:prototype-ai-admin-test-password') };
  async function executions(instance: Miniflare) {
    const response = await instance.dispatchFetch(executionsUrl, { headers: adminHeaders });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return decodeExecutions(await response.json());
  }

  test('exposes execution metadata only to an authenticated admin, read-only', async () => {
    assert.equal((await runtime.dispatchFetch(executionsUrl)).status, 401);
    assert.equal(
      (await runtime.dispatchFetch(executionsUrl, { method: 'POST', headers: adminHeaders })).status,
      405,
    );
    assert.deepEqual(await executions(runtime), []);
  });

  test('serves the AI routing panel only after operator sign-in', async () => {
    const url = 'https://buddy.test/admin/ai';
    const unauthorized = await runtime.dispatchFetch(url);
    assert.equal(unauthorized.status, 401);
    assert.match(unauthorized.headers.get('www-authenticate') ?? '', /^Basic /);
    await unauthorized.text();

    const authenticated = await runtime.dispatchFetch(url, {
      headers: { authorization: 'Basic ' + btoa('admin:prototype-ai-admin-test-password') },
    });
    assert.equal(authenticated.status, 200);
    const page = await authenticated.text();
    assert.match(page, /Interpretazione dei messaggi/);
    assert.match(page, /Riepilogo giornaliero/);
    assert.match(page, /value="save" disabled/);
  });

  async function verifyPairing(runtime: Miniflare, channel: Channel, user: string) {
    const database = await runtime.getD1Database('DB');
    const owner = await database
      .prepare('SELECT user_id FROM test_owners WHERE channel=?')
      .bind(channel)
      .first<string>('user_id');
    assert.equal(owner, user);
  }

  async function verifyAtConfirmation(runtime: Miniflare, channel: Channel, id: string, text: string) {
    const database = await runtime.getD1Database('DB');
    const row = await database
      .prepare('SELECT * FROM diary WHERE channel=? AND message_id=?')
      .bind(channel, id)
      .first<DiaryRow>();
    assert.ok(row, 'D1 must already contain the message');
    assert.equal(row.receipt, 'sending');
    assert.equal(row.owner, channel === 'telegram' ? String(telegramUser.id) : whatsappUser);
    assert.equal(text, 'Annotazione salvata.');
    assert.equal(row.audio_key, null);
    assert.equal(row.audio_bytes, null);
    if (id.endsWith('11') || id.endsWith('40') || id.endsWith('41')) assert.equal(row.text, transcript);
    confirmations.push({ channel, id });
  }

  const entries = async () =>
    (await database.prepare('SELECT * FROM diary ORDER BY channel,message_id').all<DiaryRow>()).results;

  test('verifica webhook e limita la raccolta al proprietario', async () => {
    const challenge = await runtime.dispatchFetch(
      'http://localhost/webhooks/whatsapp?' +
        new URLSearchParams({
          'hub.mode': 'subscribe',
          'hub.verify_token': whatsappVerify,
          'hub.challenge': '123456',
        }),
    );
    assert.equal(await challenge.text(), '123456');
    await expectDelivery(runtime, 'telegram', telegram(1, 'ignorato'), 401, false);
    await expectDelivery(runtime, 'whatsapp', whatsapp(1, 'ignorato'), 401, false);
    await expectDelivery(runtime, 'telegram', telegram(2, 'altro utente', { ...telegramUser, id: 123 }));
    await expectDelivery(runtime, 'whatsapp', whatsapp(2, 'altro utente', '15550100002'));
    assert.deepEqual(await entries(), []);
    assert.deepEqual(confirmations, []);
  });

  test('associa entrambi i canali con il codice e conserva il primo proprietario', async () => {
    await expectDelivery(runtime, 'telegram', telegram(3, telegramPair));
    await expectDelivery(runtime, 'whatsapp', whatsapp(3, whatsappPair));
    await expectDelivery(runtime, 'telegram', telegram(4, telegramPair, { ...telegramUser, id: 123 }));
    await expectDelivery(runtime, 'whatsapp', whatsapp(4, whatsappPair, '15550100002'));
    await verifyPairing(runtime, 'telegram', String(telegramUser.id));
    await verifyPairing(runtime, 'whatsapp', whatsappUser);
    assert.deepEqual(await entries(), []);
    assert.deepEqual(fakeErrors, []);
  });

  test('testo e vocali da entrambi i canali, con risposta solo dopo la scrittura', async () => {
    const responses = await Promise.all([
      deliver(runtime, 'telegram', telegram(10, 'Testo Telegram')),
      deliver(runtime, 'telegram', telegram(11, null)),
      deliver(runtime, 'whatsapp', whatsapp(10, 'Testo WhatsApp')),
      deliver(runtime, 'whatsapp', whatsapp(11, null)),
    ]);
    assert.deepEqual(fakeErrors, []);
    assert.deepEqual(
      responses.map((response) => response.status),
      [200, 200, 200, 200],
    );
    const rows = await entries();
    assert.equal(rows.length, 4);
    assert.equal(rows.filter((row) => row.receipt === 'sent').length, 4);
    assert.equal(rows.filter((row) => row.text === transcript).length, 2);
    assert.equal(confirmations.length, 4);
    const traces = await vi.waitFor(async () => {
      const recent = await executions(runtime);
      assert.equal(recent.filter((item) => item.input === 'voice').length, 2);
      return recent;
    });
    for (const channel of ['whatsapp', 'telegram']) {
      const voice = traces.find((item) => item.channel === channel && item.input === 'voice');
      assert.equal(voice?.status, 'ok');
      assert.deepEqual(
        voice.steps.filter((step) => step.name !== 'Lettura intento').map((step) => step.name),
        ['Download', 'Trascrizione', 'Scrittura diario', 'Risposta'],
      );
    }
    const serialized = JSON.stringify(traces);
    for (const secret of [
      transcript,
      telegramPair,
      whatsappPair,
      whatsappUser,
      'Testo Telegram',
      'Testo WhatsApp',
      '2718:11',
    ])
      assert.ok(!serialized.includes(secret));
  });

  test('WhatsApp deduplica le riconsegne e salva testi identici con ID distinti', async () => {
    const first = whatsapp(20, 'stesso testo');
    const started = confirmations.length;
    const responses = await Promise.all([
      deliver(runtime, 'whatsapp', first),
      deliver(runtime, 'whatsapp', first),
      deliver(
        runtime,
        'whatsapp',
        whatsappBatch([
          whatsappMessage(21, 'stesso testo', whatsappUser),
          whatsappMessage(22, 'stesso testo', whatsappUser),
        ]),
      ),
    ]);
    assert.ok(responses.every((response) => response.status === 200));
    assert.equal((await entries()).filter((row) => row.text === 'stesso testo').length, 3);
    assert.equal(confirmations.length - started, 3);
    assert.deepEqual(fakeErrors, []);
  });

  test('100 consegne Telegram in quattro ondate: 80 ID, duplicati e riconsegna dopo errore D1', async () => {
    const before = confirmations.length;
    const unique = Array.from({ length: 80 }, (_, index) =>
      telegram(20_000 + index * 100, 'nota replay identica'),
    );
    let deliveryAttempts = 0;
    const replay = (event: object) => {
      deliveryAttempts++;
      return deliver(runtime, 'telegram', event);
    };
    await database
      .prepare(`CREATE TRIGGER reject_replay_text BEFORE INSERT ON diary
        WHEN NEW.text = 'nota replay identica' BEGIN SELECT RAISE(ABORT, 'guasto replay simulato'); END`)
      .run();
    try {
      assert.equal((await replay(unique[0])).status, 503);
      assert.equal(confirmations.length, before);
      assert.equal((await entries()).filter((row) => row.text === 'nota replay identica').length, 0);
    } finally {
      await database.prepare('DROP TRIGGER reject_replay_text').run();
    }
    const firstWave = [unique[0], ...unique.slice(1, 20), unique[0], ...unique.slice(1, 4)];
    for (const batch of [
      firstWave,
      ...Array.from({ length: 3 }, (_, index) => {
        const start = 20 + index * 20;
        return [...unique.slice(start, start + 20), ...unique.slice(start, start + 5)];
      }),
    ]) {
      const responses = await Promise.all(batch.map(replay));
      assert.ok(responses.every((response) => response.status === 200));
    }
    const rows = (await entries()).filter((row) => row.text === 'nota replay identica');
    assert.equal(deliveryAttempts, 100, 'the corpus includes the failed D1 attempt');
    assert.equal(rows.length, 80, 'duplicate delivery IDs create no extra D1 rows');
    assert.equal(new Set(rows.map((row) => row.message_id)).size, 80);
    assert.equal(confirmations.length - before, 80, 'one confirmation per unique message ID');
    assert.equal(
      rows.filter((row) => row.text === 'nota replay identica').length,
      80,
      'identical text with distinct IDs remains distinct',
    );
    const paginationNotes = Array.from(
      { length: 11 },
      (_, index) => `nota pagina ${String(index + 1).padStart(2, '0')}`,
    );
    const paginationDate = 1795431600 - 3600;
    for (const [index, note] of paginationNotes.entries()) {
      await expectDelivery(
        runtime,
        'telegram',
        telegram(1_000 + index, note, telegramUser, { date: paginationDate }),
      );
    }
    const commandStart = commandReplies.length;
    await expectDelivery(
      runtime,
      'telegram',
      telegram(180, '/oggi', telegramUser, { entities: [{ type: 'bot_command', offset: 0, length: 5 }] }),
    );
    const firstPage = commandReplies[commandStart];
    assert.ok(firstPage);
    const firstPageNotes = [...firstPage.matchAll(/— (nota pagina \d+)/g)].map((match) => match[1]);
    assert.deepEqual(firstPageNotes, paginationNotes.slice(0, 5));
    assert.ok(!firstPage.includes(paginationNotes[5]));
    const continuation = firstPage.match(/Continua: \/oggi ([A-Za-z0-9_-]+)/)?.[1];
    assert.ok(continuation, 'a page with remaining entries exposes a continuation cursor');
    await expectDelivery(
      runtime,
      'telegram',
      telegram(181, '/oggi ' + continuation, telegramUser, {
        entities: [{ type: 'bot_command', offset: 0, length: 5 }],
      }),
    );
    const secondPage = commandReplies[commandStart + 1];
    assert.ok(secondPage);
    const secondPageNotes = [...secondPage.matchAll(/— (nota pagina \d+)/g)].map((match) => match[1]);
    assert.deepEqual(secondPageNotes, paginationNotes.slice(5, 10));
    assert.ok(paginationNotes.slice(0, 5).every((note) => !secondPage.includes(note)));
    assert.deepEqual(fakeErrors, []);
  }, 15_000);

  test('WhatsApp recupera il messaggio dopo un errore D1', async () => {
    await database
      .prepare(`CREATE TRIGGER reject_test_text BEFORE INSERT ON diary
        WHEN NEW.text = 'guasto D1' BEGIN SELECT RAISE(ABORT, 'guasto simulato'); END`)
      .run();
    const before = confirmations.length;
    const event = whatsapp(30, 'guasto D1');
    try {
      await expectDelivery(runtime, 'whatsapp', event, 503);
      assert.equal(confirmations.length, before);
      assert.ok((await entries()).every((row) => row.text !== 'guasto D1'));
    } finally {
      await database.prepare('DROP TRIGGER reject_test_text').run();
    }
    await expectDelivery(runtime, 'whatsapp', event);
    assert.equal(confirmations.length, before + 1);
  });

  test('Telegram /oggi seleziona il giorno di Roma, resta privato e non salva il comando', async () => {
    const commandEntity = [{ type: 'bot_command', offset: 0, length: 5 }];
    const romeEvening = Math.floor(Date.parse('2026-11-30T23:30:00Z') / 1000);
    const romeLater = Math.floor(Date.parse('2026-11-30T23:45:00Z') / 1000);
    const romeNextDay = Math.floor(Date.parse('2026-12-01T23:30:00Z') / 1000);
    const firstReply = commandReplies.length;
    const note = telegram(60, 'nota del primo dicembre', telegramUser, { date: romeEvening });
    await expectDelivery(runtime, 'telegram', note);
    const savedNote = (await entries()).find((row) => row.text === 'nota del primo dicembre');
    assert.ok(savedNote);
    assert.equal(savedNote.local_day, '2026-12-01');
    assert.equal(savedNote.sent_at, Date.parse('2026-11-30T23:30:00Z'));
    await expectDelivery(runtime, 'telegram', telegram(65, null, telegramUser, { date: romeEvening }));

    await expectDelivery(
      runtime,
      'telegram',
      telegram(61, '/oggi', telegramUser, { date: romeLater, entities: commandEntity }),
    );
    const today = commandReplies.slice(firstReply).join('\n');
    assert.ok(today.includes('Diario di oggi (2026-12-01):'));
    assert.ok(today.includes('nota del primo dicembre'));
    assert.ok(today.includes(transcript));
    assert.equal(
      (await entries()).some((row) => row.text === '/oggi'),
      false,
    );

    const beforeGroup = commandReplies.length;
    await expectDelivery(
      runtime,
      'telegram',
      telegram(62, '/oggi', telegramUser, {
        date: romeLater,
        chatType: 'group',
        entities: commandEntity,
      }),
    );
    assert.equal(commandReplies.length, beforeGroup, 'group commands do not produce a diary response');
    await expectDelivery(
      runtime,
      'telegram',
      telegram(63, '/oggi', { ...telegramUser, id: 987 }, { date: romeLater, entities: commandEntity }),
    );
    assert.equal(commandReplies.length, beforeGroup, 'a private non-owner cannot read the diary');

    await expectDelivery(
      runtime,
      'telegram',
      telegram(64, '/oggi', telegramUser, { date: romeNextDay, entities: commandEntity }),
    );
    assert.equal(commandReplies.at(-1), 'Oggi non hai ancora annotato nulla.');
    const beforeReplayCount = (await entries()).filter(
      (row) => row.text === 'nota del primo dicembre',
    ).length;
    await expectDelivery(runtime, 'telegram', note);
    const afterReplay = (await entries()).filter((row) => row.text === 'nota del primo dicembre');
    assert.equal(
      afterReplay.length,
      beforeReplayCount,
      'replaying the incoming update preserves its original day and row',
    );
    assert.equal(afterReplay[0].local_day, '2026-12-01');
    assert.equal((await entries()).filter((row) => row.text === '/oggi').length, 0);
    assert.deepEqual(fakeErrors, []);
  });

  test('vocale indisponibile e recupero con riconsegna', async () => {
    const before = confirmations.length;
    const requests = [
      ['telegram', telegram(40, null)],
      ['whatsapp', whatsapp(40, null)],
    ] as const;
    failMedia = true;
    try {
      for (const [channel, event] of requests) await expectDelivery(runtime, channel, event, 503);
      assert.equal(confirmations.length, before);
      assert.ok((await entries()).every((row) => !row.message_id.endsWith('40')));
    } finally {
      failMedia = false;
    }
    for (const [channel, event] of requests) await expectDelivery(runtime, channel, event);
    assert.equal(confirmations.length, before + 2);
  });

  test('un errore STT non salva una nota vuota e la riconsegna recupera il vocale', async () => {
    const event = telegram(41, null);
    const before = confirmations.length;
    failTranscription = true;
    try {
      await expectDelivery(runtime, 'telegram', event, 503);
      assert.equal(confirmations.length, before);
      assert.ok((await entries()).every((row) => !row.message_id.endsWith(':41')));
    } finally {
      failTranscription = false;
    }
    await expectDelivery(runtime, 'telegram', event);
    assert.equal(confirmations.length, before + 1);
    assert.deepEqual(fakeErrors, []);
  });

  function voiceQueueOptions(db: string, persist: string, queueName: string): MiniflareOptions {
    return {
      ...options,
      d1Databases: { DB: db },
      d1Persist: join(storage.path, persist),
      queueProducers: { VOICE_QUEUE: { queueName, deliveryDelay: 1 } },
      queueConsumers: { [queueName]: { maxBatchSize: 1, maxRetries: 3, retryDelay: 1 } },
    };
  }

  test('la coda Telegram ritenta il vocale e sopprime una consegna duplicata', async () => {
    const queueRuntime = new Miniflare(
      voiceQueueOptions('buddy-voice-queue', 'queue-d1', 'buddy-voice-jobs'),
    );
    const previousDatabase = database;
    const messageId = `${telegramUser.id}:70`;
    const event = telegram(70, null, telegramUser, {
      date: 1795431600,
      caption: 'nota vocale con didascalia',
    });
    const previousQueuedVoiceConfirmationId = queuedVoiceConfirmationId;
    const previousFailQueuedTranscriptionOnce = failQueuedTranscriptionOnce;

    try {
      database = await migrate(queueRuntime);
      await expectDelivery(queueRuntime, 'telegram', telegram(69, telegramPair));
      await verifyPairing(queueRuntime, 'telegram', String(telegramUser.id));
      const beforeConfirmations = confirmations.length;
      const beforeTranscriptions = transcriptionRequests;
      queuedVoiceConfirmationId = messageId;
      failQueuedTranscriptionOnce = true;
      await expectDelivery(queueRuntime, 'telegram', event);
      assert.equal(
        (await entries()).some((row) => row.message_id === messageId),
        false,
        'authenticated voice ingress returns after enqueue, before queue processing',
      );

      const deadline = Date.now() + 15_000;
      while (confirmations.length === beforeConfirmations && Date.now() < deadline) await setTimeout(25);

      assert.equal(confirmations.length, beforeConfirmations + 1);
      assert.equal(
        transcriptionRequests,
        beforeTranscriptions + 2,
        'the transient STT failure is retried once',
      );
      const saved = (await entries()).filter((row) => row.message_id === messageId);
      assert.equal(saved.length, 1);
      assert.equal(saved[0].text, `nota vocale con didascalia\n${transcript}`);
      assert.equal(saved[0].receipt, 'sent');
      assert.equal(saved[0].audio_key, null);
      assert.equal(saved[0].audio_bytes, null);

      await expectDelivery(queueRuntime, 'telegram', event);
      await setTimeout(2_500);
      assert.equal((await entries()).filter((row) => row.message_id === messageId).length, 1);
      assert.equal(confirmations.length, beforeConfirmations + 1);
      assert.deepEqual(fakeErrors, []);
    } finally {
      database = previousDatabase;
      queuedVoiceConfirmationId = previousQueuedVoiceConfirmationId;
      failQueuedTranscriptionOnce = previousFailQueuedTranscriptionOnce;
      await queueRuntime.dispose();
    }
  }, 20_000);

  test('un file_id Telegram non valido termina il job e non blocca un nuovo vocale', async () => {
    const queueRuntime = new Miniflare(
      voiceQueueOptions('buddy-invalid-voice', 'invalid-voice-d1', 'buddy-invalid-voice-jobs'),
    );
    const previousDatabase = database;
    const previousInvalidId = invalidTelegramFileId;
    const previousQueuedConfirmation = queuedVoiceConfirmationId;
    const beforeReplies = commandReplies.length;
    const beforeConfirmations = confirmations.length;
    const beforeLookups = telegramFileLookups.length;
    const beforeTranscriptions = transcriptionRequests;
    const badId = 'injected-invalid-file-id';
    const badMessageId = `${telegramUser.id}:715`;
    try {
      database = await migrate(queueRuntime);
      await expectDelivery(queueRuntime, 'telegram', telegram(714, telegramPair));
      await verifyPairing(queueRuntime, 'telegram', String(telegramUser.id));
      invalidTelegramFileId = badId;
      queuedVoiceConfirmationId = badMessageId;
      const badEvent = telegram(715, null, telegramUser, { fileId: badId });
      await expectDelivery(queueRuntime, 'telegram', badEvent);
      const deadline = Date.now() + 15_000;
      while (commandReplies.length === beforeReplies && Date.now() < deadline) await setTimeout(25);
      assert.equal(commandReplies.length, beforeReplies + 1);
      assert.match(
        commandReplies.at(-1) ?? '',
        /Non riesco più a scaricare quel vocale\. Inviamelo di nuovo oppure scrivimi\./i,
        commandReplies.at(-1),
      );
      assert.equal(telegramFileLookups.length, beforeLookups + 1);
      assert.equal(telegramFileLookups.at(-1), badId);
      await vi.waitFor(async () => {
        const failed = (await executions(queueRuntime)).find((item) => item.parentId);
        assert.equal(failed?.status, 'error');
        assert.ok(failed.steps.some((step) => step.name === 'Download' && step.status === 'error'));
      });
      assert.equal(transcriptionRequests, beforeTranscriptions);
      assert.deepEqual(fakeErrors, []);
      assert.equal(
        (await entries()).some((row) => row.message_id === badMessageId),
        false,
      );
      assert.equal(telegramReplyParameters.at(-1), 715);
      assert.deepEqual(
        await database
          .prepare('SELECT status, job_json FROM voice_deferred_jobs WHERE message_id=?')
          .bind(badMessageId)
          .first(),
        { status: 'done', job_json: null },
      );

      await expectDelivery(queueRuntime, 'telegram', badEvent);
      await setTimeout(2_500);
      assert.equal(telegramFileLookups.length, beforeLookups + 1);
      assert.equal(commandReplies.length, beforeReplies + 1);
      assert.equal(transcriptionRequests, beforeTranscriptions);

      invalidTelegramFileId = null;
      const validMessageId = `${telegramUser.id}:716`;
      queuedVoiceConfirmationId = validMessageId;
      await expectDelivery(queueRuntime, 'telegram', telegram(716, null));
      const validDeadline = Date.now() + 15_000;
      let saved: DiaryRow | null = null;
      while (saved?.receipt !== 'sent' && Date.now() < validDeadline) {
        saved = await database
          .prepare("SELECT * FROM diary WHERE channel='telegram' AND message_id=?")
          .bind(validMessageId)
          .first<DiaryRow>();
        if (saved?.receipt !== 'sent') await setTimeout(25);
      }
      assert.equal(transcriptionRequests, beforeTranscriptions + 1);
      assert.equal(saved?.receipt, 'sent');
      assert.equal(confirmations.length, beforeConfirmations + 1);
      assert.deepEqual(confirmations.at(-1), { channel: 'telegram', id: validMessageId });
      assert.deepEqual(fakeErrors, []);
    } finally {
      database = previousDatabase;
      invalidTelegramFileId = previousInvalidId;
      queuedVoiceConfirmationId = previousQueuedConfirmation;
      await queueRuntime.dispose();
    }
  }, 25_000);

  test('un vocale in attesa di quota riparte una sola volta dopo il riavvio', async () => {
    const queueOptions = voiceQueueOptions(
      'buddy-voice-restart',
      'voice-restart-d1',
      'buddy-voice-restart-jobs',
    );
    let queueRuntime = new Miniflare(queueOptions);
    const previousDatabase = database;
    const messageId = `${telegramUser.id}:72`;
    const event = telegram(72, null, telegramUser, { date: 1795431600 });
    const previousQueuedVoiceConfirmationId = queuedVoiceConfirmationId;
    const previousFailQueuedVoiceQuota = failQueuedVoiceQuota;

    try {
      database = await migrate(queueRuntime);
      await expectDelivery(queueRuntime, 'telegram', telegram(73, telegramPair));
      await verifyPairing(queueRuntime, 'telegram', String(telegramUser.id));

      const beforeConfirmations = confirmations.length;
      const beforeTranscriptions = transcriptionRequests;
      queuedVoiceConfirmationId = messageId;
      failQueuedVoiceQuota = true;
      await expectDelivery(queueRuntime, 'telegram', event);
      assert.equal(
        await database
          .prepare('SELECT 1 FROM diary WHERE channel=? AND message_id=?')
          .bind('telegram', messageId)
          .first(),
        null,
        'no diary note is created while the queued transcription is quota blocked',
      );

      const parkDeadline = Date.now() + 15_000;
      let parked: { job_json: string | null; next_attempt_at: number; status: string } | null = null;
      while (!parked && Date.now() < parkDeadline) {
        parked = await database
          .prepare(
            'SELECT job_json,next_attempt_at,status FROM voice_deferred_jobs WHERE owner_id=? AND message_id=?',
          )
          .bind(String(telegramUser.id), messageId)
          .first();
        if (!parked) await setTimeout(25);
      }
      assert.ok(parked, '3036 is recorded as a durable deferred voice job');
      assert.equal(parked.status, 'pending');
      assert.ok(parked.job_json);
      const readQuotaWait = () =>
        database
          .prepare('SELECT quota_until FROM voice_quota_waits WHERE owner_id=?')
          .bind(String(telegramUser.id))
          .first<{ quota_until: number }>();
      const quotaWait = await readQuotaWait();
      assert.deepEqual(quotaWait, { quota_until: parked.next_attempt_at });
      assert.equal(confirmations.length, beforeConfirmations);
      assert.equal(transcriptionRequests, beforeTranscriptions + 1);
      const ingress = (await executions(queueRuntime)).find((item) => item.status === 'queued');
      assert.ok(ingress);
      assert.deepEqual(JSON.parse(parked.job_json), {
        executionId: ingress.id,
        userId: String(telegramUser.id),
        messageId,
        threadId: 'telegram:2718',
        sentAt: 1795431600000,
        localDay: '2026-11-23',
        fileId: 'telegram-voice',
        fileSize: audio.length,
        caption: '',
      });
      assert.deepEqual(
        await database.prepare('SELECT user_id FROM test_owners WHERE channel=?').bind('telegram').first(),
        { user_id: String(telegramUser.id) },
      );

      await queueRuntime.dispose();
      queueRuntime = new Miniflare(queueOptions);
      database = await queueRuntime.getD1Database('DB');
      assert.deepEqual(
        await database
          .prepare(
            'SELECT job_json,next_attempt_at,status FROM voice_deferred_jobs WHERE owner_id=? AND message_id=?',
          )
          .bind(String(telegramUser.id), messageId)
          .first(),
        parked,
        'the exact parked job survives reopening the same D1 persistence',
      );
      assert.deepEqual(await readQuotaWait(), quotaWait, 'the owner quota wait also survives reopening D1');
      await verifyPairing(queueRuntime, 'telegram', String(telegramUser.id));
      assert.equal((await entries()).length, 0, 'restart does not create a diary row');
      assert.equal(confirmations.length, beforeConfirmations, 'restart does not confirm the voice');
      assert.equal(transcriptionRequests, beforeTranscriptions + 1, 'restart does not re-enqueue the voice');

      // Keep the first scheduled tick safely before its gate; the second advances only this fixture's D1 gate.
      const gate = Date.now() + 60_000;
      await database
        .prepare('UPDATE voice_deferred_jobs SET next_attempt_at=? WHERE owner_id=? AND message_id=?')
        .bind(gate, String(telegramUser.id), messageId)
        .run();
      await database
        .prepare('UPDATE voice_quota_waits SET quota_until=? WHERE owner_id=?')
        .bind(gate, String(telegramUser.id))
        .run();
      failQueuedVoiceQuota = false;
      assert.equal(
        (await queueRuntime.dispatchFetch('http://localhost/cdn-cgi/handler/scheduled')).status,
        200,
      );
      assert.equal(
        transcriptionRequests,
        beforeTranscriptions + 1,
        'scheduled does not process before the gate',
      );
      assert.equal(confirmations.length, beforeConfirmations);

      const now = Date.now();
      await database
        .prepare('UPDATE voice_deferred_jobs SET next_attempt_at=? WHERE owner_id=? AND message_id=?')
        .bind(now - 1, String(telegramUser.id), messageId)
        .run();
      await database
        .prepare('UPDATE voice_quota_waits SET quota_until=? WHERE owner_id=?')
        .bind(now - 1, String(telegramUser.id))
        .run();
      assert.equal(
        (await queueRuntime.dispatchFetch('http://localhost/cdn-cgi/handler/scheduled')).status,
        200,
      );
      const resumeDeadline = Date.now() + 15_000;
      let saved: DiaryRow | null = null;
      while (!saved && Date.now() < resumeDeadline) {
        saved = await database
          .prepare('SELECT * FROM diary WHERE channel=? AND message_id=?')
          .bind('telegram', messageId)
          .first<DiaryRow>();
        if (!saved) await setTimeout(25);
      }
      assert.ok(saved, 'scheduled recovers the due job after the quota clears');
      assert.equal(saved.text, transcript);
      assert.equal(saved.receipt, 'sent');
      assert.equal(saved.sent_at, 1795431600000);
      assert.equal(saved.local_day, '2026-11-23');
      assert.equal(saved.audio_key, null);
      assert.equal(saved.audio_bytes, null);
      assert.equal(confirmations.length, beforeConfirmations + 1);
      assert.deepEqual(confirmations.at(-1), { channel: 'telegram', id: messageId });
      assert.equal(transcriptionRequests, beforeTranscriptions + 2);
      assert.deepEqual(
        await database
          .prepare('SELECT status,job_json FROM voice_deferred_jobs WHERE owner_id=? AND message_id=?')
          .bind(String(telegramUser.id), messageId)
          .first(),
        { status: 'done', job_json: null },
      );

      assert.equal(
        (await queueRuntime.dispatchFetch('http://localhost/cdn-cgi/handler/scheduled')).status,
        200,
      );
      assert.equal((await entries()).filter((row) => row.message_id === messageId).length, 1);
      assert.equal(
        confirmations.length,
        beforeConfirmations + 1,
        'a later tick cannot duplicate note or confirmation',
      );
      assert.equal(transcriptionRequests, beforeTranscriptions + 2);
      assert.deepEqual(fakeErrors, []);
    } finally {
      failQueuedVoiceQuota = previousFailQueuedVoiceQuota;
      database = previousDatabase;
      queuedVoiceConfirmationId = previousQueuedVoiceConfirmationId;
      await queueRuntime.dispose();
    }
  }, 35_000);

  test('la capacità temporaneamente esaurita porta alla DLQ e consente il redrive', async () => {
    const queueRuntime = new Miniflare({
      host: '127.0.0.1',
      d1Persist: join(storage.path, 'dlq-d1'),
      workers: [
        {
          ...options,
          name: 'voice-main',
          d1Databases: { DB: 'buddy-voice-dlq-test' },
          queueProducers: {
            VOICE_QUEUE: { queueName: 'buddy-voice-dlq-jobs', deliveryDelay: 1 },
          },
          queueConsumers: {
            'buddy-voice-dlq-jobs': {
              maxBatchSize: 1,
              maxRetries: 1,
              retryDelay: 1,
              deadLetterQueue: 'buddy-voice-dead',
            },
          },
        },
        {
          name: 'dlq-witness',
          modules: true,
          script: `export default {
            async queue(batch, env) {
              for (const message of batch.messages) {
                await env.DB.prepare('INSERT INTO parked_voice_jobs (job) VALUES (?)')
                  .bind(JSON.stringify(message.body)).run();
              }
            }
          }`,
          d1Databases: { DB: 'buddy-voice-dlq-test' },
          queueConsumers: { 'buddy-voice-dead': { maxBatchSize: 1 } },
        },
      ],
    });
    const previousDatabase = database;
    const messageId = `${telegramUser.id}:71`;
    const event = telegram(71, null, telegramUser, {
      date: 1795431600,
      caption: 'nota vocale da redrive',
    });
    const previousQueuedVoiceConfirmationId = queuedVoiceConfirmationId;
    const previousFailVoiceCapacity = failVoiceCapacity;

    try {
      database = await migrate(queueRuntime, 'voice-main');
      await database.prepare('CREATE TABLE parked_voice_jobs (job TEXT NOT NULL)').run();
      await expectDelivery(queueRuntime, 'telegram', telegram(68, telegramPair));
      await verifyPairing(queueRuntime, 'telegram', String(telegramUser.id));

      const beforeConfirmations = confirmations.length;
      const beforeTranscriptions = transcriptionRequests;
      queuedVoiceConfirmationId = messageId;
      failVoiceCapacity = true;
      await expectDelivery(queueRuntime, 'telegram', event);

      const deadline = Date.now() + 15_000;
      let parkedRows: { job: string }[] = [];
      while (parkedRows.length === 0 && Date.now() < deadline) {
        parkedRows = (await database.prepare('SELECT job FROM parked_voice_jobs').all<{ job: string }>())
          .results;
        if (parkedRows.length === 0) await setTimeout(25);
      }
      assert.equal(parkedRows.length, 1, 'the exhausted message reaches the configured DLQ');
      assert.equal(
        confirmations.length,
        beforeConfirmations,
        'a failed voice is not acknowledged to the user',
      );
      assert.ok(
        transcriptionRequests >= beforeTranscriptions + 2,
        'the original delivery and retry both ran',
      );

      const parkedJob = JSON.parse(parkedRows[0].job) as Record<string, unknown>;
      assert.deepEqual(Object.keys(parkedJob).sort(), [
        'caption',
        'executionId',
        'fileId',
        'fileSize',
        'localDay',
        'messageId',
        'sentAt',
        'threadId',
        'userId',
      ]);
      assert.equal(parkedJob.messageId, messageId);
      const attempts = (await executions(queueRuntime)).filter(
        (item) => item.parentId === parkedJob.executionId,
      );
      assert.ok(attempts.length >= 2 && attempts.every((item) => item.status === 'retry'));
      assert.equal(parkedJob.caption, 'nota vocale da redrive');
      assert.equal('audio' in parkedJob, false, 'the DLQ contains metadata, not audio bytes');

      failVoiceCapacity = false;
      const producer = await queueRuntime.getQueueProducer<Record<string, unknown>>(
        'VOICE_QUEUE',
        'voice-main',
      );
      await producer.send(parkedJob);

      const redriveDeadline = Date.now() + 15_000;
      while (confirmations.length === beforeConfirmations && Date.now() < redriveDeadline)
        await setTimeout(25);
      assert.equal(confirmations.length, beforeConfirmations + 1);
      const saved = (
        await database
          .prepare('SELECT * FROM diary WHERE channel=? AND message_id=?')
          .bind('telegram', messageId)
          .all<DiaryRow>()
      ).results;
      assert.equal(saved.length, 1, 'redrive writes one annotation');
      assert.equal(saved[0].text, `nota vocale da redrive\n${transcript}`);
      assert.equal(saved[0].receipt, 'sent');
      assert.equal(
        confirmations.at(-1)?.id,
        messageId,
        'the one confirmation replies to the original message',
      );
      assert.deepEqual(fakeErrors, []);
    } finally {
      failVoiceCapacity = previousFailVoiceCapacity;
      database = previousDatabase;
      queuedVoiceConfirmationId = previousQueuedVoiceConfirmationId;
      await queueRuntime.dispose();
    }
  }, 35_000);

  test('conferma incerta con fonte già acquisita', async () => {
    const event = telegram(50, 'conferma incerta');
    const before = confirmations.length;
    failConfirmation = true;
    try {
      await expectDelivery(runtime, 'telegram', event);
    } finally {
      failConfirmation = false;
    }
    assert.equal((await entries()).find((row) => row.text === 'conferma incerta')?.receipt, 'unknown');
    await expectDelivery(runtime, 'telegram', event);
    assert.equal(confirmations.length, before + 1);
  });

  test('Telegram /promemoria configura, mette in pausa, riprende e applica override giornaliero', async () => {
    const command = (
      id: number,
      name: string,
      args = '',
      owner = telegramUser,
      chatType: 'private' | 'group' = 'private',
      date = 1795431600,
    ) =>
      telegram(id, `/${name}${args ? ` ${args}` : ''}`, owner, {
        date,
        chatType,
        entities: [{ type: 'bot_command', offset: 0, length: name.length + 1 }],
      });
    const readSettings = async () =>
      database
        .prepare('SELECT version, settings_json FROM reminder_settings WHERE owner_id=?')
        .bind(String(telegramUser.id))
        .first<{ version: number; settings_json: string }>();
    const repliesBefore = commandReplies.length;
    await expectDelivery(runtime, 'telegram', command(3001, 'promemoria', 'aiuto'));
    assert.match(commandReplies.at(-1) ?? '', /configura .*pausa.*riprendi.*oggi.*anteprima/);
    assert.equal(await readSettings(), null, 'help is read-only');
    await expectDelivery(runtime, 'telegram', command(3002, 'promemoria', 'anteprima'));
    assert.match(commandReplies.at(-1) ?? '', /non sono ancora configurati/);
    assert.equal(await readSettings(), null, 'preview does not materialize defaults in D1');

    await expectDelivery(
      runtime,
      'telegram',
      command(3003, 'promemoria', 'configura Europe/Rome lun,mer,ven 09:00,18:00'),
    );
    let stored = await readSettings();
    assert.ok(stored);
    assert.equal(stored.version, 1);
    assert.deepEqual(JSON.parse(stored.settings_json), {
      policy: {
        owner: String(telegramUser.id),
        timeZone: 'Europe/Rome',
        weekdays: [1, 3, 5],
        slots: ['09:00', '18:00'],
      },
      paused: false,
      deferreds: [],
    });
    await expectDelivery(runtime, 'telegram', command(3004, 'promemoria', 'pausa'));
    stored = await readSettings();
    assert.ok(stored);
    assert.equal(stored.version, 2);
    assert.equal(JSON.parse(stored.settings_json).paused, true);
    await expectDelivery(runtime, 'telegram', command(3005, 'promemoria', 'riprendi'));
    stored = await readSettings();
    assert.ok(stored);
    assert.equal(stored.version, 3);
    assert.equal(JSON.parse(stored.settings_json).paused, false);

    const localDate = '2026-11-23'; // 2026-11-23T09:00Z is 10:00 in Rome.
    const mondayMorning = Math.floor(Date.parse(`${localDate}T09:00:00Z`) / 1000);
    await expectDelivery(
      runtime,
      'telegram',
      command(3006, 'promemoria', 'oggi 11:15,20:30', telegramUser, 'private', mondayMorning),
    );
    stored = await readSettings();
    assert.ok(stored);
    assert.equal(stored.version, 4);
    assert.deepEqual(JSON.parse(stored.settings_json).todayOverride, {
      localDate,
      slots: ['11:15', '20:30'],
    });
    assert.equal(commandReplies.length, repliesBefore + 6);

    const beforeUnauthorized = commandReplies.length;
    const beforeUnauthorizedSettings = stored.settings_json;
    await expectDelivery(runtime, 'telegram', command(3007, 'promemoria', 'pausa', telegramUser, 'group'));
    await expectDelivery(
      runtime,
      'telegram',
      command(3008, 'promemoria', 'pausa', { ...telegramUser, id: 987 }),
    );
    assert.equal(commandReplies.length, beforeUnauthorized, 'group and outsider commands remain silent');
    assert.equal(
      (await readSettings())?.settings_json,
      beforeUnauthorizedSettings,
      'unauthorized updates cannot mutate D1',
    );
    assert.deepEqual(fakeErrors, []);
  });

  test('Telegram /obiettivi è accessibile come comando nativo e completa solo su richiesta esplicita', async () => {
    const commandEntity = [{ type: 'bot_command', offset: 0, length: 10 }];
    const send = (
      id: number,
      args: string,
      owner = telegramUser,
      chatType: 'private' | 'group' = 'private',
    ) =>
      deliver(
        runtime,
        'telegram',
        telegram(id, `/obiettivi${args ? ` ${args}` : ''}`, owner, { entities: commandEntity, chatType }),
      );
    const readGoal = async (goalId: string) =>
      database
        .prepare('SELECT revision, goal_json FROM goals WHERE owner_id=? AND goal_id=?')
        .bind(String(telegramUser.id), goalId)
        .first<{ revision: number; goal_json: string }>();
    const repliesBefore = commandReplies.length;
    assert.equal((await send(3101, 'aiuto')).status, 200);
    assert.match(commandReplies.at(-1) ?? '', /crea <giornaliero\|settimanale\|mensile>/);
    assert.equal((await send(3102, 'crea settimanale | Camminare | Tre uscite | 1/3/uscite')).status, 200);
    const goalId = `goal-${telegramUser.id}:3102`;
    let row = await readGoal(goalId);
    assert.ok(row, 'the create command persists a goal in D1');
    assert.equal(row.revision, 1);
    assert.equal(JSON.parse(row.goal_json).status, 'active');
    const createdJson = row.goal_json;
    assert.equal((await send(3102, 'crea settimanale | Camminare | Tre uscite | 1/3/uscite')).status, 200);
    row = await readGoal(goalId);
    assert.ok(row);
    assert.equal(row.revision, 1, 'replaying the create message does not create another revision');
    assert.equal(row.goal_json, createdJson, 'replay preserves the original D1 record');
    assert.equal((await send(3103, `rinomina ${goalId} | Passeggiare`)).status, 200);
    row = await readGoal(goalId);
    assert.ok(row);
    assert.equal(row.revision, 2);
    assert.equal(JSON.parse(row.goal_json).title, 'Passeggiare');
    assert.equal((await send(3104, 'lista')).status, 200);
    assert.match(commandReplies.at(-1) ?? '', /Passeggiare .*active/);
    assert.equal(
      JSON.parse((await readGoal(goalId))!.goal_json).status,
      'active',
      'a listed goal stays open before explicit completion',
    );
    assert.equal((await send(3105, `completa ${goalId}`)).status, 200);
    row = await readGoal(goalId);
    assert.ok(row);
    assert.equal(row.revision, 3);
    assert.equal(JSON.parse(row.goal_json).status, 'completed');
    assert.equal((await send(3106, `elimina ${goalId}`)).status, 200);
    row = await readGoal(goalId);
    assert.ok(row);
    assert.equal(row.revision, 4);
    assert.equal(
      JSON.parse(row.goal_json).status,
      'deleted',
      'delete retains the final historical record in D1',
    );

    const beforeUnauthorized = commandReplies.length;
    assert.equal((await send(3107, 'lista', telegramUser, 'group')).status, 200);
    assert.equal((await send(3108, 'lista', { ...telegramUser, id: 987 })).status, 200);
    assert.equal(commandReplies.length, beforeUnauthorized, 'group and outsider commands remain silent');
    assert.equal(commandReplies.length, repliesBefore + 7);
    assert.deepEqual(fakeErrors, []);
  });

  test('Telegram /collega attraversa la Mini App, verifica l’account e mostra lo stato', async () => {
    const paired = await database
      .prepare('SELECT user_id FROM test_owners WHERE channel=?')
      .bind('telegram')
      .first<string>('user_id');
    if (!paired) await expectDelivery(runtime, 'telegram', telegram(3149, telegramPair));
    const send = (id: number, text: string, user = telegramUser) =>
      deliver(
        runtime,
        'telegram',
        telegram(id, text, user, {
          entities: [{ type: 'bot_command', offset: 0, length: text.split(' ')[0]!.length }],
        }),
      );
    const replies = commandReplies.length;
    assert.equal((await send(3150, '/collega linear', { ...telegramUser, id: 987 })).status, 200);
    assert.equal(commandReplies.length, replies);
    assert.equal((await send(3151, '/integrazioni')).status, 200);
    assert.match(commandReplies.at(-1) ?? '', /GitHub.*indisponibile[\s\S]*Linear.*\/collega linear/iu);
    assert.equal((await send(3152, '/collega linear')).status, 200);
    const token = (commandReplies.at(-1) ?? '').match(
      /https:\/\/t\.me\/buddy_test_bot\/connect\?startapp=([\w-]{43})/u,
    )?.[1];
    assert.ok(token);

    const page = await runtime.dispatchFetch('https://buddy.test/integrazioni');
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
    assert.match(await page.text(), /src="\/integrazioni\/app\.js"/u);
    const script = await runtime.dispatchFetch('https://buddy.test/integrazioni/app.js');
    assert.equal(script.status, 200);
    assert.match(await script.text(), /WebApp\?\.initData/u);

    const fields = {
      auth_date: String(Math.floor(Date.now() / 1000)),
      start_param: token,
      user: JSON.stringify({ id: telegramUser.id }),
    };
    const check = Object.entries(fields)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => `${key}=${value}`)
      .join('\n');
    const secret = createHmac('sha256', 'WebAppData').update('12345:fake').digest();
    const hash = createHmac('sha256', secret).update(check).digest('hex');
    const begin = await runtime.dispatchFetch('https://buddy.test/integrazioni/avvia', {
      method: 'POST',
      headers: { origin: 'https://buddy.test', 'content-type': 'application/json' },
      body: JSON.stringify({ initData: new URLSearchParams({ ...fields, hash }).toString() }),
    });
    assert.equal(begin.status, 200);
    assert.equal(begin.headers.get('set-cookie'), null);
    const { handoffUrl, confirmationCode } = (await begin.json()) as {
      handoffUrl: string;
      confirmationCode: string;
    };
    const browser = new URL(handoffUrl);
    assert.equal(browser.origin, 'https://buddy.test');
    assert.equal(browser.pathname, '/integrazioni/browser');
    assert.match(confirmationCode, /^\d{8}$/u);
    const handoff = browser.hash.slice(1);
    browser.hash = '';
    const browserPage = await runtime.dispatchFetch(browser.href);
    assert.equal(browserPage.status, 200);
    assert.match(browserPage.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/u);
    const browserScript = await runtime.dispatchFetch('https://buddy.test/integrazioni/browser.js');
    assert.equal(browserScript.status, 200);
    assert.match(await browserScript.text(), /history\.replaceState/u);
    const redemption = await runtime.dispatchFetch(browser.href, {
      method: 'POST',
      headers: { origin: browser.origin, 'content-type': 'application/json' },
      body: JSON.stringify({ handoff, confirmationCode }),
    });
    assert.equal(redemption.status, 200);
    assert.match(redemption.headers.get('set-cookie') ?? '', /SameSite=Lax/u);
    const { authorizationUrl } = (await redemption.json()) as { authorizationUrl: string };
    const authorize = new URL(authorizationUrl);
    assert.equal(authorize.origin, 'https://linear.app');
    assert.equal(authorize.searchParams.get('scope'), 'read');
    const callback = new URL(authorize.searchParams.get('redirect_uri')!);
    callback.searchParams.set('state', authorize.searchParams.get('state')!);
    callback.searchParams.set('code', 'prototype-oauth-code');
    const cookie = redemption.headers.get('set-cookie')?.split(';')[0];
    assert.ok(cookie);
    const result = await runtime.dispatchFetch(callback.href, { headers: { cookie } });
    assert.deepEqual(fakeErrors, []);
    assert.equal(result.status, 200);
    assert.match(await result.text(), /Linear collegato come Ada Prototype/u);
    assert.equal((await send(3153, '/integrazioni')).status, 200);
    assert.match(commandReplies.at(-1) ?? '', /Linear.*collegato come Ada Prototype/u);
    assert.equal((await send(3154, '/risorse linear team')).status, 200);
    assert.match(commandReplies.at(-1) ?? '', new RegExp(`Team Prototype.*${linearTeamId}`, 'u'));
    assert.equal((await send(3155, `/segui linear team ${linearTeamId}`)).status, 200);
    assert.match(commandReplies.at(-1) ?? '', /Team Prototype aggiunto/u);
    assert.equal((await send(3156, '/risorse selezionate linear')).status, 200);
    assert.match(commandReplies.at(-1) ?? '', new RegExp(`Team Prototype.*${linearTeamId}`, 'u'));
    const deliverEvidence = async (item: number, actor: string, team: string, delivery: number) => {
      const now = Date.now();
      const body = JSON.stringify({
        type: 'Issue',
        action: 'update',
        createdAt: '2026-11-30T09:00:00.000Z',
        webhookTimestamp: now,
        organizationId: 'prototype-org',
        actor: { type: 'user', id: actor },
        data: {
          id: `f6220d9f-72b6-4c1b-8a83-${String(item).padStart(12, '0')}`,
          identifier: `PT-${item}`,
          teamId: team,
        },
      });
      return runtime.dispatchFetch('https://buddy.test/webhooks/integrazioni/linear', {
        method: 'POST',
        body,
        headers: {
          'content-type': 'application/json',
          'linear-event': 'Issue',
          'linear-timestamp': String(now),
          'linear-delivery': `ca31a7de-543c-4882-8e2d-${String(delivery).padStart(12, '0')}`,
          'linear-signature': createHmac('sha256', 'prototype-linear-webhook').update(body).digest('hex'),
        },
      });
    };
    assert.equal((await deliverEvidence(1, linearUserId, linearTeamId, 1)).status, 200);
    assert.equal((await deliverEvidence(1, linearUserId, linearTeamId, 2)).status, 200);
    assert.equal((await deliverEvidence(2, otherLinearUserId, linearTeamId, 3)).status, 200);
    assert.equal((await deliverEvidence(3, linearUserId, otherLinearTeamId, 4)).status, 200);
    assert.equal((await send(3160, '/evidenze')).status, 200);
    const evidence = commandReplies.at(-1) ?? '';
    assert.match(evidence, /Attività personale.*PT-1/u);
    assert.match(evidence, /Contesto.*PT-2/u);
    assert.match(evidence, /import in attesa/u);
    assert.equal([...evidence.matchAll(/PT-1/gu)].length, 1);
    assert.doesNotMatch(evidence, /PT-3/u);
    const scheduled = await runtime.dispatchFetch('http://localhost/cdn-cgi/handler/scheduled');
    assert.equal(scheduled.status, 200);
    assert.equal((await send(3162, '/evidenze')).status, 200);
    assert.match(commandReplies.at(-1) ?? '', /Contesto.*PT-4/u);
    assert.match(commandReplies.at(-1) ?? '', /letture fino al/u);
    assert.equal((await send(3157, `/rimuovirisorsa linear team ${linearTeamId}`)).status, 200);
    assert.equal((await send(3155, `/segui linear team ${linearTeamId}`)).status, 200);
    assert.equal((await send(3158, '/risorse selezionate linear')).status, 200);
    assert.doesNotMatch(commandReplies.at(-1) ?? '', /Team Prototype/u);
    assert.equal((await send(3159, '/scollega linear')).status, 200);
    assert.match(commandReplies.at(-1) ?? '', /Linear scollegato da Buddy/u);
    assert.equal((await send(3161, '/evidenze')).status, 200);
    assert.doesNotMatch(commandReplies.at(-1) ?? '', /PT-[12]/u);
    assert.deepEqual(
      await database
        .prepare(
          'SELECT status,credentials_ciphertext FROM integration_connections WHERE owner_id=? AND provider=?',
        )
        .bind(String(telegramUser.id), 'linear')
        .first(),
      { status: 'revoked', credentials_ciphertext: null },
    );
    assert.deepEqual(fakeErrors, []);
  });

  test('Telegram /correggi conserva il giorno originale e segnala i report da aggiornare', async () => {
    const sentAt = Math.floor(Date.parse('2026-12-10T18:00:00Z') / 1_000);
    const original = telegram(3201, 'nota iniziale', telegramUser, { date: sentAt });
    await expectDelivery(runtime, 'telegram', original);
    const entryId = `${telegramUser.id}:3201`;
    const version = async () =>
      database
        .prepare('SELECT input_version FROM daily_note_days WHERE owner_id=? AND local_day=?')
        .bind(String(telegramUser.id), '2026-12-10')
        .first<number>('input_version');
    assert.equal(await version(), 1);

    const notes = createDailyNoteStore(database);
    const ownerId = String(telegramUser.id);
    const nextDayTime = (sentAt + 86_400) * 1_000;
    assert.equal(
      await notes.acquireLease(ownerId, '2026-12-10', 1, 'closed-note-test', nextDayTime, 60_000),
      true,
    );
    assert.equal(
      await notes.finalize({
        ownerId,
        localDay: '2026-12-10',
        version: 1,
        token: 'closed-note-test',
        now: nextDayTime,
        finalizedAt: nextDayTime,
        sourceSnapshot: (await notes.readSources(ownerId, '2026-12-10', 10)).rows,
        considerations: { text: 'Una prima riflessione distinta.' },
      }),
      true,
    );

    const report = telegram(3204, '/settimana', telegramUser, {
      date: sentAt + 4 * 86_400,
      entities: [{ type: 'bot_command', offset: 0, length: 10 }],
    });
    await expectDelivery(runtime, 'telegram', report);
    assert.match(commandReplies.at(-1) ?? '', /Report settimana.*aggiornato[\s\S]*prima riflessione/i);
    assert.doesNotMatch(commandReplies.at(-1) ?? '', /nota iniziale/i);

    const correction = telegram(3202, '/correggi nota aggiornata', telegramUser, {
      date: sentAt + 86_400,
      replyTo: original.message,
      entities: [{ type: 'bot_command', offset: 0, length: 9 }],
    });
    await expectDelivery(runtime, 'telegram', correction);
    assert.match(commandReplies.at(-1) ?? '', /Annotazione corretta/);
    assert.equal(await version(), 2);
    const source = (await entries()).find((row) => row.message_id === entryId);
    assert.ok(source);
    assert.equal(source.text, 'nota aggiornata');
    assert.equal(source.local_day, '2026-12-10');
    const receipt = await database
      .prepare('SELECT old_text,new_text FROM diary_corrections WHERE owner_id=? AND command_id=?')
      .bind(String(telegramUser.id), `${telegramUser.id}:3202`)
      .first<{ old_text: string; new_text: string }>();
    assert.deepEqual(receipt, { old_text: 'nota iniziale', new_text: 'nota aggiornata' });

    await expectDelivery(runtime, 'telegram', correction);
    await expectDelivery(runtime, 'telegram', original);
    assert.equal(await version(), 2);
    assert.equal((await entries()).find((row) => row.message_id === entryId)?.text, 'nota aggiornata');

    const closedNote = telegram(3203, '/giorno', telegramUser, {
      date: sentAt + 86_400,
      entities: [{ type: 'bot_command', offset: 0, length: 7 }],
    });
    await expectDelivery(runtime, 'telegram', closedNote);
    assert.match(
      commandReplies.at(-1) ?? '',
      /revisione 1[\s\S]*in aggiornamento[\s\S]*Considerazioni[\s\S]*prima riflessione[\s\S]*Annotazioni originali[\s\S]*nota iniziale/i,
    );
    await expectDelivery(runtime, 'telegram', report);
    assert.match(commandReplies.at(-1) ?? '', /Report precedente non aggiornato/);
    assert.deepEqual(fakeErrors, []);
  });

  test('il riepilogo chiuso usa un service binding Workerd nativo', async () => {
    const isolatedStorage = await mkdtempDisposable(join(tmpdir(), 'buddy-summary-'));
    const previousRuntime = runtime;
    const previousDatabase = database;
    const previousConfirmations = confirmations.length;
    const { script, ...workerOptions } = options;
    const earlierDay = '2025-09-30';
    const localDay = '2025-10-14';
    const sentAt = Math.floor(Date.parse(`${localDay}T12:00:00Z`) / 1_000);
    const noteText = 'Ho completato la prova del riepilogo.';
    const summaryText = 'Ho chiuso la prova e individuato il prossimo passo.';
    const ownerId = String(telegramUser.id);
    const earlierNoteText = 'Ho annotato la prova precedente.';
    const providerScript = `export default { async fetch(request) {
      if (request.method !== 'POST' || new URL(request.url).pathname !== '/daily') return new Response('wrong method or path', { status: 503 });
      const body = await request.json();
      if (body.ownerId !== ${JSON.stringify(ownerId)} || body.version !== 1) return new Response('wrong context', { status: 503 });
      if (body.localDay === ${JSON.stringify(earlierDay)}) {
        if (JSON.stringify(body.sources) !== ${JSON.stringify(JSON.stringify([{ messageId: `${ownerId}:3305`, sentAt: Date.parse(`${earlierDay}T12:00:00Z`), text: earlierNoteText }]))}) return new Response('wrong earlier context', { status: 503 });
        return Response.json({ text: ${JSON.stringify(summaryText)}, padding: 'x'.repeat(20 * 1024) });
      }
      if (body.localDay !== ${JSON.stringify(localDay)} || JSON.stringify(body.sources) !== ${JSON.stringify(JSON.stringify([{ messageId: `${ownerId}:3301`, sentAt: sentAt * 1_000, text: noteText }]))}) return new Response('wrong later context', { status: 503 });
      return Response.json({ text: ${JSON.stringify(summaryText)} });
    } };`;
    const isolated = new Miniflare({
      host: workerOptions.host,
      unsafeTriggerHandlers: true,
      d1Persist: join(isolatedStorage.path, 'd1'),
      workers: [
        {
          ...workerOptions,
          name: 'buddy-runtime',
          script,
          serviceBindings: { DAILY_SUMMARIZER: 'synthetic-daily-summarizer' },
        },
        {
          name: 'synthetic-daily-summarizer',
          modules: [{ type: 'ESModule', path: 'index.js', contents: providerScript }],
          compatibilityDate: '2026-07-30',
        },
      ],
    });
    try {
      runtime = isolated;
      database = await migrate(isolated, 'buddy-runtime');

      await expectDelivery(isolated, 'telegram', telegram(3300, telegramPair));
      await expectDelivery(isolated, 'telegram', telegram(3301, noteText, telegramUser, { date: sentAt }));
      await expectDelivery(
        isolated,
        'telegram',
        telegram(3305, earlierNoteText, telegramUser, {
          date: Math.floor(Date.parse(`${earlierDay}T12:00:00Z`) / 1_000),
        }),
      );
      const source = await database
        .prepare('SELECT text,local_day FROM diary WHERE channel=? AND message_id=?')
        .bind('telegram', `${ownerId}:3301`)
        .first<{ text: string; local_day: string }>();
      assert.deepEqual(source, { text: noteText, local_day: localDay });

      assert.equal((await isolated.dispatchFetch('http://localhost/cdn-cgi/handler/scheduled')).status, 200);
      const deferred = await database
        .prepare(
          'SELECT input_version,final_version,retry_version,retry_after FROM daily_note_days WHERE owner_id=? AND local_day=?',
        )
        .bind(ownerId, earlierDay)
        .first<{
          input_version: number;
          final_version: number;
          retry_version: number | null;
          retry_after: number | null;
        }>();
      assert.deepEqual(deferred && { ...deferred, retry_after: deferred.retry_after !== null }, {
        input_version: 1,
        final_version: 0,
        retry_version: 1,
        retry_after: true,
      });
      const releasedGate = await database
        .prepare('SELECT lease_token FROM daily_summarizer_gate WHERE singleton=1')
        .first<{ lease_token: string | null }>();
      assert.equal(releasedGate?.lease_token, null, 'oversized 2xx releases the shared gate');

      // The next scheduled tick skips the deferred earlier day and can finalize the later day.
      assert.equal((await isolated.dispatchFetch('http://localhost/cdn-cgi/handler/scheduled')).status, 200);
      const finalized = await database
        .prepare(
          'SELECT d.input_version,d.final_version,r.considerations_json,r.source_snapshot_json FROM daily_note_days d JOIN daily_note_revisions r ON r.owner_id=d.owner_id AND r.local_day=d.local_day AND r.input_version=d.final_version WHERE d.owner_id=? AND d.local_day=?',
        )
        .bind(ownerId, localDay)
        .first<{
          input_version: number;
          final_version: number;
          considerations_json: string;
          source_snapshot_json: string;
        }>();
      assert.ok(finalized, 'scheduled Workerd run writes a D1 finalization revision');
      assert.equal(finalized.input_version, 1);
      assert.equal(finalized.final_version, 1);
      assert.deepEqual(JSON.parse(finalized.considerations_json), { text: summaryText });
      assert.deepEqual(JSON.parse(finalized.source_snapshot_json), [
        { messageId: `${ownerId}:3301`, sentAt: sentAt * 1_000, text: noteText },
      ]);

      const sendCommand = (id: number, commandName: string) =>
        deliver(
          isolated,
          'telegram',
          telegram(id, commandName, telegramUser, {
            date: Math.floor(Date.parse('2026-12-01T12:00:00Z') / 1_000),
            entities: [{ type: 'bot_command', offset: 0, length: commandName.split(' ')[0]!.length }],
          }),
        );
      assert.equal((await sendCommand(3302, `/giorno ${localDay}`)).status, 200);
      assert.match(commandReplies.at(-1) ?? '', /revisione 1[\s\S]*Ho chiuso la prova/u);
      assert.equal((await sendCommand(3303, `/settimana ${localDay}`)).status, 200);
      assert.match(
        commandReplies.at(-1) ?? '',
        /Report settimana[\s\S]*revisione 1[\s\S]*Ho chiuso la prova/u,
      );
      assert.equal((await sendCommand(3304, `/mese ${localDay}`)).status, 200);
      assert.match(commandReplies.at(-1) ?? '', /Report mese[\s\S]*revisione 1[\s\S]*Ho chiuso la prova/u);
      assert.deepEqual(fakeErrors, []);
    } finally {
      await isolated.dispose();
      runtime = previousRuntime;
      database = previousDatabase;
      confirmations.splice(previousConfirmations);
      await isolatedStorage.remove();
    }
  });

  test('interpreta diario e attività in chat e conserva l’appunto originale dopo un chiarimento', async () => {
    const originalRuntime = runtime;
    const originalDb = database;
    const originalConfirmationCount = confirmations.length;
    const outbound = options.outboundService;
    assert.equal(typeof outbound, 'function');
    if (typeof outbound !== 'function') throw new Error('Fake API unavailable');
    const captured: Array<
      TelegramReply & {
        reply_markup?: { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };
      }
    > = [];
    const classifierInputs: string[] = [];
    const note = 'Perché oggi mi sento così stanco?';
    const askToday = 'Mi rileggi quello che ho annotato finora?';
    const ambiguous = 'A proposito di quello che ho scritto oggi…';
    const offline = 'Forse ricordami di questa cosa.';
    const askTasks = 'Che cosa ho ancora da fare e cosa è già fatto?';
    const demoOptions: MiniflareOptions = {
      ...options,
      d1Databases: { DB: 'buddy-diary-demo' },
      d1Persist: join(storage.path, 'diary-demo-d1'),
      queueProducers: { VOICE_QUEUE: { queueName: 'buddy-demo-voice' } },
      queueConsumers: { 'buddy-demo-voice': { maxBatchSize: 1 } },
      serviceBindings: {
        async DIARY_INTENT_CLASSIFIER(request: Request) {
          assert.equal(request.url, 'https://diary-intent.internal/classify');
          const body = (await request.json()) as { text: string };
          assert.deepEqual(Object.keys(body), ['text']);
          classifierInputs.push(body.text);
          if (body.text === offline) return new Response(null, { status: 503 });
          const intent =
            body.text === askToday || body.text === transcript
              ? 'today'
              : body.text === askTasks
                ? 'tasks'
                : body.text === ambiguous
                  ? 'clarify'
                  : 'save';
          return Response.json({ intent });
        },
      },
      async outboundService(request: Request, instance: Miniflare) {
        const path = new URL(request.url).pathname;
        if (path.endsWith('/answerCallbackQuery')) return Response.json({ ok: true, result: true });
        if (path.endsWith('/sendMessage'))
          captured.push((await request.clone().json()) as (typeof captured)[number]);
        return outbound(request, instance);
      },
    };
    const demo = new Miniflare(demoOptions);
    try {
      runtime = demo;
      database = await migrate(demo);
      const send = async (id: number, text: string | null) => {
        const cmd = text?.startsWith('/') ? text.split(/\s+/u)[0] : undefined;
        const entities = cmd ? [{ type: 'bot_command', offset: 0, length: cmd.length }] : undefined;
        await expectDelivery(demo, 'telegram', telegram(id, text, telegramUser, { entities }));
      };
      await send(4100, telegramPair);
      await expectDelivery(demo, 'telegram', telegram(4199, note, { ...telegramUser, id: 987 }));
      assert.equal(classifierInputs.length, 0);
      const outside = telegram(4198, '/attivita aggiungi Non consentita', telegramUser, {
        chatType: 'group',
        entities: [{ type: 'bot_command', offset: 0, length: 9 }],
      });
      await expectDelivery(demo, 'telegram', outside);
      assert.equal(await database.prepare('SELECT COUNT(*) AS total FROM tasks').first<number>('total'), 0);
      await send(4101, note);
      await send(4101, note);
      assert.deepEqual(classifierInputs.slice(), [note]);
      await send(4102, askToday);
      const naturalReply = captured.at(-1)?.text;
      assert.ok(naturalReply?.includes(note));
      await send(4103, '/oggi');
      assert.equal(captured.at(-1)?.text, naturalReply);

      const beforeQueuedVoice = captured.length;
      await send(4104, null);
      const deadline = Date.now() + 10_000;
      while (captured.length === beforeQueuedVoice && Date.now() < deadline) await setTimeout(25);
      assert.equal(captured.at(-1)?.text, naturalReply);
      assert.ok(classifierInputs.includes(transcript));
      assert.deepEqual(
        (await entries()).map(({ message_id }) => message_id),
        ['2718:4101'],
      );

      await send(4105, ambiguous);
      const keyboard = captured.at(-1)?.reply_markup?.inline_keyboard.flat();
      const save = keyboard?.find((button) => button.text === 'Salva come appunto');
      const today = keyboard?.find((button) => button.text === 'Mostra gli appunti');
      assert.ok(save && today);
      const choose = (update: number, data: string, from = telegramUser) =>
        deliver(demo, 'telegram', {
          update_id: update,
          callback_query: {
            id: String(update),
            data,
            from,
            chat_instance: 'buddy',
            message: { ...telegram(4150, 'Chiarimento').message, from: botUser },
          },
        });
      assert.equal((await choose(4201, save.callback_data, { ...telegramUser, id: 987 })).status, 200);
      assert.equal((await entries()).length, 1);
      assert.equal((await choose(4202, save.callback_data)).status, 200);
      assert.equal((await choose(4203, save.callback_data)).status, 200);
      assert.equal((await choose(4204, today.callback_data)).status, 200);
      const afterChoice = await entries();
      assert.equal(afterChoice.length, 2);
      assert.equal(afterChoice[1].message_id, '2718:4105');
      assert.equal(afterChoice[1].sent_at, 1795431600 * 1000);
      assert.equal(afterChoice[1].text, ambiguous);
      assert.match(captured.at(-1)?.text ?? '', /Hai già scelto/u);

      await send(4106, offline);
      assert.equal((await entries()).length, 2);
      const readChoice = captured
        .at(-1)
        ?.reply_markup?.inline_keyboard.flat()
        .find((button) => button.text === 'Mostra gli appunti');
      assert.ok(readChoice);
      assert.equal((await choose(4205, readChoice.callback_data)).status, 200);
      assert.match(captured.at(-1)?.text ?? '', /Diario di oggi|Oggi non hai ancora annotato/u);
      assert.equal((await entries()).length, 2);
      await send(4112, '/attivita aggiungi Rileggere la bozza | 2026-12-10');
      await send(4113, '/attivita aggiungi Chiamare il dentista');
      await send(4114, '/attivita completa 4112');
      await send(4115, askTasks);
      assert.match(
        captured.at(-1)?.text ?? '',
        /Da fare[\s\S]*Chiamare il dentista[\s\S]*Completate[\s\S]*Rileggere la bozza[\s\S]*2026-12-10/u,
      );
      assert.equal((await entries()).length, 2);
      for (let index = 0; index < 10; index += 1) {
        await send(4300 + index, `/attivita aggiungi Attivita pagina ${index}`);
      }
      await send(4310, '/attivita');
      assert.match(captured.at(-1)?.text ?? '', /Altre attivit.*\/attivita 2/u);
      await send(4311, '/attivita 2');
      const secondPage = captured.at(-1)?.text ?? '';
      assert.match(secondPage, /^Pagina 2\nDa fare[\s\S]*Attivita pagina 9/u);
      assert.equal(secondPage.includes('Attivita pagina 0'), false);
      assert.equal((await entries()).length, 2, 'task page commands never become diary notes');
      await send(4116, offline);
      const traces = await executions(demo);
      const voice = traces.find((item) => item.input === 'voice' && item.intent === 'today');
      assert.ok(voice?.parentId);
      assert.ok(traces.some((item) => item.id === voice.parentId && item.status === 'queued'));
      assert.ok(traces.some((item) => item.input === 'command' && item.status === 'ok'));
      assert.ok(
        traces.some(
          (item) =>
            item.intent === 'clarify' &&
            item.steps.some((step) => step.name === 'Decisione' && step.status === 'error'),
        ),
      );
      assert.equal(traces.filter((item) => item.input === 'text' && item.intent === 'save').length, 1);
      await demo.setOptions({ ...demoOptions, serviceBindings: {} });
      database = await demo.getD1Database('DB');
      await send(4102, askToday);
      await send(4106, offline);
      assert.equal((await entries()).length, 2, 'the recorded intent outlives the classifier binding');
      const fallback = telegram(4117, '/salva', telegramUser, {
        replyTo: telegram(4116, offline).message,
        entities: [{ type: 'bot_command', offset: 0, length: 6 }],
      });
      failConfirmation = true;
      try {
        await expectDelivery(demo, 'telegram', fallback);
      } finally {
        failConfirmation = false;
      }
      await vi.waitFor(async () => {
        const failed = (await executions(demo)).find(
          (item) => item.input === 'command' && item.status === 'error',
        );
        assert.ok(failed);
        assert.ok(failed.steps.some((step) => step.name === 'Risposta' && step.status === 'error'));
        assert.ok(failed.steps.some((step) => step.name === 'Scrittura diario' && step.status === 'ok'));
      });
      assert.equal((await entries()).find((row) => row.message_id === '2718:4116')?.text, offline);
      assert.equal((await entries()).length, 3);
      assert.deepEqual(fakeErrors, []);
    } finally {
      runtime = originalRuntime;
      database = originalDb;
      confirmations.splice(originalConfirmationCount);
      await demo.dispose();
    }
  }, 30_000);

  test('propaga una correzione Telegram a giorno, settimana, mese e STATUS con la stessa fonte', async () => {
    const originalRuntime = runtime;
    const originalDb = database;
    const originalConfirmations = confirmations.length;
    const sentAt = (day: string) => Date.parse(day + 'T12:00:00Z') / 1_000;
    const today = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Europe/Rome',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    const previousMonth = new Date(today + 'T00:00:00Z');
    previousMonth.setUTCDate(1);
    previousMonth.setUTCMonth(previousMonth.getUTCMonth() - 1);
    previousMonth.setUTCDate(8 + ((8 - previousMonth.getUTCDay()) % 7));
    const earlierDay = previousMonth.toISOString().slice(0, 10);
    previousMonth.setUTCDate(previousMonth.getUTCDate() + 1);
    const correctedDay = previousMonth.toISOString().slice(0, 10);
    const earlierText = 'Ho tracciato il percorso dell’atlante.';
    const originalText = 'Forse riesco a finire due tavole dell’atlante.';
    const correctedText = 'Ho completato quattro tavole dell’atlante.';
    const otherWeekText = 'Ho aperto il quaderno del progetto Orione.';
    const currentText = 'Ho preparato la copertina dell’atlante.';
    const sourceId = telegramUser.id + ':5102';
    const earlierSourceId = telegramUser.id + ':5101';
    const otherWeekSourceId = telegramUser.id + ':5115';
    const otherWeekDate = new Date(earlierDay + 'T00:00:00Z');
    otherWeekDate.setUTCDate(22);
    const otherWeekDay = otherWeekDate.toISOString().slice(0, 10);
    assert.notEqual(otherWeekDay.slice(0, 7), today.slice(0, 7), 'the tested month must be closed');
    assert.equal(otherWeekDay.slice(0, 7), earlierDay.slice(0, 7), 'both notes belong to the same month');
    assert.notEqual(
      Math.floor(
        (Date.parse(otherWeekDay + 'T00:00:00Z') - Date.parse(correctedDay + 'T00:00:00Z')) / 604_800_000,
      ),
      0,
      'the second note must be in a different week',
    );
    const calls: string[] = [];
    const demo = new Miniflare({
      ...options,
      bindings: { ...options.bindings, BUDDY_BRIEFING_MORNING: '08:00', BUDDY_BRIEFING_EVENING: '22:00' },
      d1Databases: { DB: 'buddy-correction' },
      d1Persist: join(storage.path, 'correction-d1'),
      serviceBindings: {
        async DAILY_SUMMARIZER(request: Request) {
          const { localDay, sources } = (await request.json()) as {
            localDay: string;
            sources: Array<{ messageId: string; text: string }>;
          };
          calls.push(localDay);
          return Response.json({
            text: 'Riepilogo verificato: ' + sources.map((source) => source.text).join(' '),
            facts: sources.map((source) => ({
              type: source.text === originalText ? 'reflection' : 'progress',
              description: source.text,
              area: source.text === otherWeekText ? 'Orione' : 'Atlante',
              sourceNoteId: source.messageId,
            })),
          });
        },
      },
    });
    try {
      runtime = demo;
      database = await migrate(demo);
      const push = async (id: number, message: string, day = today, replyTo?: object) => {
        const cmd = message.startsWith('/') ? message.split(' ')[0] : undefined;
        const entities = cmd ? [{ type: 'bot_command', offset: 0, length: cmd.length }] : undefined;
        const replyCount = commandReplies.length;
        await expectDelivery(
          demo,
          'telegram',
          telegram(id, message, telegramUser, {
            date: sentAt(day),
            entities,
            replyTo,
          }),
        );
        if (!cmd) return '';
        assert.ok(commandReplies.length > replyCount, `${message} must send a fresh command reply`);
        return commandReplies.at(-1)!;
      };
      // Run setup ticks outside the briefing windows, independent of the wall clock.
      const tick = async (time = Date.parse(today + 'T12:00:00Z')) => {
        const url = 'http://localhost/cdn-cgi/handler/scheduled?time=' + time;
        assert.equal((await demo.dispatchFetch(url)).status, 200);
      };
      await push(5100, telegramPair);
      await push(5101, earlierText, earlierDay);
      await push(5102, originalText, correctedDay);
      await push(5115, otherWeekText, otherWeekDay);
      await push(5103, '/attivita aggiungi Verificare le tavole || atlante');
      await tick();
      await tick();
      await tick();
      assert.equal(calls.filter((day) => day === earlierDay).length, 1);
      assert.equal(calls.filter((day) => day === correctedDay).length, 1);
      assert.equal(calls.filter((day) => day === otherWeekDay).length, 1);
      await vi.waitFor(async () => {
        const summaries = (await executions(demo)).filter((item) => item.input === 'summary');
        assert.equal(summaries.length, 3);
        assert.ok(summaries.every((item) => item.steps[0].name === 'Riepilogo AI' && item.status === 'ok'));
      });

      const initialDaily = await push(5104, '/giorno ' + correctedDay);
      assert.ok(
        initialDaily.includes('revisione 1') &&
          initialDaily.includes(originalText) &&
          initialDaily.includes(sourceId),
        initialDaily,
      );
      const initialWeek = await push(5105, '/settimana ' + correctedDay);
      assert.ok(initialWeek.includes(originalText) && initialWeek.includes(sourceId), initialWeek);
      assert.match(
        initialWeek,
        /Statistiche: 2 fatti in 2 giornate; attività 0, progresso 1, impegno 0, riflessione 1/u,
      );
      assert.ok(
        !initialWeek.includes(otherWeekText) && !initialWeek.includes(otherWeekSourceId),
        initialWeek,
      );
      const initialMonth = await push(5106, '/mese ' + correctedDay);
      assert.match(
        initialMonth,
        /Statistiche: 3 fatti in 3 giornate; attività 0, progresso 2, impegno 0, riflessione 1/u,
      );
      assert.ok(
        initialMonth.includes(originalText) &&
          initialMonth.includes(sourceId) &&
          initialMonth.includes(otherWeekText) &&
          initialMonth.includes(otherWeekSourceId),
        initialMonth,
      );
      const initialStatus = await push(5107, '/status Atlante');
      assert.ok(
        initialStatus.includes(earlierText) &&
          initialStatus.includes('Verificare le tavole') &&
          initialStatus.includes(earlierSourceId) &&
          !initialStatus.includes(otherWeekText) &&
          !initialStatus.includes(otherWeekSourceId),
        initialStatus,
      );

      const originalMessage = telegram(5102, originalText, telegramUser, {
        date: sentAt(correctedDay),
      }).message;
      assert.match(
        await push(5108, '/correggi ' + correctedText, today, originalMessage),
        /Annotazione corretta/u,
      );
      assert.match(await push(5109, '/giorno ' + correctedDay), /in aggiornamento/u);
      await tick();
      const daily = await push(5110, '/giorno ' + correctedDay);
      assert.ok(
        daily.includes('revisione 2') &&
          daily.includes(correctedText) &&
          daily.includes(sourceId) &&
          !daily.includes(originalText),
        daily,
      );
      const correctedWeek = await push(5112, '/settimana ' + correctedDay);
      assert.match(
        correctedWeek,
        /Statistiche: 2 fatti in 2 giornate; attività 0, progresso 2, impegno 0, riflessione 0/u,
      );
      assert.ok(
        correctedWeek.includes(correctedText) &&
          correctedWeek.includes(sourceId) &&
          !correctedWeek.includes(originalText) &&
          !correctedWeek.includes(otherWeekText) &&
          !correctedWeek.includes(otherWeekSourceId),
        correctedWeek,
      );
      const correctedMonth = await push(5113, '/mese ' + correctedDay);
      assert.match(
        correctedMonth,
        /Statistiche: 3 fatti in 3 giornate; attività 0, progresso 3, impegno 0, riflessione 0/u,
      );
      assert.ok(
        correctedMonth.includes(correctedText) &&
          correctedMonth.includes(sourceId) &&
          !correctedMonth.includes(originalText) &&
          correctedMonth.includes(otherWeekText) &&
          correctedMonth.includes(otherWeekSourceId),
        correctedMonth,
      );
      const status = await push(5114, '/status Atlante');
      assert.ok(
        status.includes(correctedText) &&
          status.includes(sourceId) &&
          !status.includes(originalText) &&
          !status.includes(otherWeekText) &&
          !status.includes(otherWeekSourceId),
        status,
      );
      const note = await createDailyNoteStore(database).readLatest(String(telegramUser.id), correctedDay);
      assert.equal(note?.facts[0].sourceNoteId, sourceId);
      assert.equal(note?.sourceSnapshot[0].text, correctedText);
      assert.equal(calls.filter((day) => day === correctedDay).length, 2);

      await push(5116, currentText);
      const briefingStart = commandReplies.length;
      const atLocal = (utcClock: string) => Date.parse(today + 'T' + utcClock + 'Z');
      const summerTime =
        new Intl.DateTimeFormat('en-GB', {
          timeZone: 'Europe/Rome',
          hour: '2-digit',
          hourCycle: 'h23',
        }).format(new Date(atLocal('12:00:00'))) === '14';
      const morning = atLocal(summerTime ? '06:00:00' : '07:00:00');
      const evening = atLocal(summerTime ? '20:00:00' : '21:00:00');
      await tick(morning);
      await tick(morning + 60_000);
      await tick(evening);
      await tick(evening + 60_000);
      const briefings = commandReplies.slice(briefingStart);
      assert.equal(
        briefings.filter((reply) => reply.startsWith('Buongiorno')).length,
        1,
        briefings.join('\n'),
      );
      assert.equal(
        briefings.filter((reply) => reply.startsWith('Buona sera')).length,
        1,
        briefings.join('\n'),
      );
      assert.ok(briefings[0]?.includes('Verificare le tavole'));
      assert.ok(briefings[1]?.includes(currentText) && briefings[1].includes('2718:5116'));
      assert.equal(await createDailyNoteStore(database).readLatest(String(telegramUser.id), today), null);
      assert.equal(calls.filter((day) => day === today).length, 1);
      assert.deepEqual(fakeErrors, []);
    } finally {
      runtime = originalRuntime;
      database = originalDb;
      confirmations.splice(originalConfirmations);
      await demo.dispose();
    }
  }, 30_000);

  test('riavvio del runtime e replay senza nuove conferme', async () => {
    const before = confirmations.length;
    const originals = await entries();
    await runtime.dispose();
    runtime = new Miniflare(options);
    database = await runtime.getD1Database('DB');
    assert.deepEqual(await entries(), originals);
    const transcriptionsBeforeReplay = transcriptionRequests;
    await expectDelivery(runtime, 'telegram', telegram(11, null));
    await expectDelivery(runtime, 'whatsapp', whatsapp(11, null));
    assert.equal(confirmations.length, before);
    assert.equal(transcriptionRequests, transcriptionsBeforeReplay);
    assert.deepEqual(fakeErrors, []);
  });
});
