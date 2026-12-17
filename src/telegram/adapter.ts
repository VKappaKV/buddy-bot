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
    const key: string = Buffer.from(await crypto.subtle.digest('SHA-256', identity)).toString('hex');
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
}
