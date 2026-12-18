import { logger, type Env } from '../runtime/env.ts';
import { sha256Hex } from '../crypto.ts';
import {
  TelegramAdapter,
  type TelegramAdapterConfig,
  type TelegramMessage,
  type TelegramUser,
} from '@chat-adapter/telegram';
import type { WebhookOptions } from 'chat';

// Keep only a completed profile per isolate. Chat, in-flight requests and message state are request-local.
const profileLifetimeMs = 5 * 60_000;
let profile: { key: string; expiresAt: number; bot: TelegramUser } | undefined;

export class BuddyTelegramAdapter extends TelegramAdapter {
  private readonly queueVoice: boolean;
  private readonly ctx?: ExecutionContext;

  constructor(config: TelegramAdapterConfig, queueVoice: boolean, ctx?: ExecutionContext) {
    super(config);
    this.queueVoice = queueVoice;
    this.ctx = ctx;
  }

  protected override async telegramFetch<TResult>(
    ...args: Parameters<TelegramAdapter['telegramFetch']>
  ): Promise<TResult> {
    if (args[0] !== 'getMe' || !this.staticBotToken) return super.telegramFetch<TResult>(...args);

    const identity = new TextEncoder().encode(JSON.stringify([this.apiBaseUrl, this.staticBotToken]));
    const key = await sha256Hex(identity);
    if (profile && profile.key === key && Date.now() < profile.expiresAt) return profile.bot as TResult;

    const bot = await super.telegramFetch<TelegramUser>(...args);
    if (bot?.is_bot === true && Number.isSafeInteger(bot.id) && bot.id > 0 && bot.username) {
      profile = { key, expiresAt: Date.now() + profileLifetimeMs, bot };
    }
    return bot as TResult;
  }

  protected override startTypingForPrivateMessage(
    message: TelegramMessage,
    threadId: string,
    options?: WebhookOptions,
  ): void {
    if (this.queueVoice && (message.voice || message.audio)) return;
    // Only the typing indicator can outlive the webhook. Delivery and storage must still finish.
    const ctx = this.ctx;
    super.startTypingForPrivateMessage(
      message,
      threadId,
      ctx ? { ...options, waitUntil: (task) => ctx.waitUntil(task) } : options,
    );
  }

  sendAiBudgetAlert(ownerId: string, text: string) {
    return this.telegramFetch('sendMessage', { chat_id: ownerId, text }, { timeoutMs: 10_000 });
  }
}

export function telegramAdapter(env: Env, ctx?: ExecutionContext) {
  const token = env.TELEGRAM_BOT_TOKEN || env.TELEGRAM_TOKEN;
  if (!token || !env.TELEGRAM_WEBHOOK_SECRET) throw new Error('Telegram adapter unavailable');
  const config = {
    botToken: token,
    secretToken: env.TELEGRAM_WEBHOOK_SECRET,
    mode: 'webhook',
    apiUrl: env.TELEGRAM_API_URL,
    persistThreadHistory: false,
    longMessages: 'split',
    logger,
  } as const;
  return new BuddyTelegramAdapter(config, Boolean(env.VOICE_QUEUE), ctx);
}
