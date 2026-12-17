import { createMemoryState } from '@chat-adapter/state-memory';
import { Chat, ConsoleLogger } from 'chat';
import { afterEach, expect, it, vi } from 'vitest';
import { BuddyTelegramAdapter } from '../../src/telegram/adapter.ts';

const logger = new ConsoleLogger('silent');

function makeChat(botToken: string, apiUrl = 'https://telegram.test', ctx?: ExecutionContext) {
  const adapter = new BuddyTelegramAdapter(
    { botToken, apiUrl, secretToken: 'test-secret', mode: 'webhook', logger },
    false,
    ctx,
  );
  const chat = new Chat({
    userName: 'buddy',
    adapters: { telegram: adapter },
    state: createMemoryState(),
    logger,
  });
  return { chat, adapter };
}

async function initialize(botToken: string, apiUrl?: string) {
  const { chat, adapter } = makeChat(botToken, apiUrl);
  try {
    await chat.initialize();
    return { id: adapter.botUserId, username: adapter.userName };
  } finally {
    await chat.shutdown();
  }
}

const profile = (username: string) =>
  Response.json({ ok: true, result: { id: 12345, is_bot: true, first_name: 'Buddy', username } });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('reuses only a fresh bot identity for the same token and Telegram endpoint', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
  const fetch = vi.fn(async () => profile('first_bot'));
  vi.stubGlobal('fetch', fetch);
  const initial = await initialize('12345:first');
  expect(initial).toEqual({ id: '12345', username: 'first_bot' });
  expect(await initialize('12345:first')).toEqual(initial);
  expect(fetch).toHaveBeenCalledTimes(1);

  clock.mockReturnValue(1_800_000_300_000);
  fetch.mockImplementation(async () => profile('renamed_bot'));
  expect((await initialize('12345:first')).username).toBe('renamed_bot');
  await initialize('12345:rotated');
  await initialize('12345:rotated', 'https://other.test');
  expect(fetch).toHaveBeenCalledTimes(4);
});

it('retries failed identity lookups on the next request', async () => {
  const fetch = vi.fn(async () => profile('recovered_bot')).mockRejectedValueOnce(new Error('offline'));
  vi.stubGlobal('fetch', fetch);
  expect((await initialize('12345:recovery')).id).toBeUndefined();
  expect((await initialize('12345:recovery')).username).toBe('recovered_bot');
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('keeps message handling on the webhook while typing runs in the background', async () => {
  const background: Promise<unknown>[] = [];
  const delivery: Promise<unknown>[] = [];
  const ctx = { waitUntil: (task: Promise<unknown>) => background.push(task) } as unknown as ExecutionContext;
  const { chat, adapter } = makeChat('12345:typing', undefined, ctx);
  vi.stubGlobal('fetch', async () => profile('typing_bot'));
  const typing = vi.spyOn(adapter, 'startTyping').mockResolvedValue(undefined);
  const handled = vi.fn(async () => {});
  chat.onDirectMessage(handled);
  try {
    const request = new Request('https://buddy.test/webhooks/telegram', {
      method: 'POST',
      headers: { 'x-telegram-bot-api-secret-token': 'test-secret' },
      body: JSON.stringify({
        update_id: 1,
        message: {
          message_id: 1,
          date: 1795431600,
          text: 'Nota',
          chat: { id: 2718, type: 'private' },
          from: { id: 2718, is_bot: false, first_name: 'Tester' },
        },
      }),
    });
    await chat.webhooks.telegram(request, { waitUntil: (task) => delivery.push(task) });
    await Promise.all(delivery);
    expect(typing).toHaveBeenCalledOnce();
    expect(background).toHaveLength(1);
    expect(delivery.length).toBeGreaterThan(0);
    expect(handled).toHaveBeenCalledOnce();
    await Promise.all(background);
  } finally {
    await chat.shutdown();
  }
});
