import { createWhatsAppAdapter, WhatsAppAdapter } from '@chat-adapter/whatsapp';
import { logger } from '../runtime/env.ts';
import type { Env } from '../runtime/env.ts';

const fakeWhatsAppOrigin = 'https://whatsapp.test';

type MediaTransport = NonNullable<Parameters<WhatsAppAdapter['downloadMedia']>[1]>;

class LocalWhatsAppAdapter extends WhatsAppAdapter {
  override downloadMedia(id: string) {
    // shortcut: use the local fetch mock for media bytes; verify the SDK's default transport on real WhatsApp later.
    return super.downloadMedia(id, async (url, signal, headers) => {
      if (url.origin !== fakeWhatsAppOrigin) throw new Error('Only the fake media host is allowed');
      const response = await fetch(url, {
        signal,
        headers: { ...headers, 'accept-encoding': 'identity' },
        redirect: 'manual',
      });
      const reader = response.body?.getReader();
      return {
        statusCode: response.status,
        headers: Object.fromEntries(response.headers),
        destroy() {
          void reader?.cancel().catch(() => {});
        },
        async *[Symbol.asyncIterator]() {
          if (!reader) return;
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) return;
              yield value;
            }
          } finally {
            reader.releaseLock();
          }
        },
      } as Awaited<ReturnType<MediaTransport>>;
    });
  }
}

export function whatsappAdapter(env: Env) {
  const config = {
    accessToken: env.WHATSAPP_ACCESS_TOKEN!,
    appSecret: env.WHATSAPP_APP_SECRET!,
    phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID!,
    verifyToken: env.WHATSAPP_VERIFY_TOKEN!,
    apiUrl: env.WHATSAPP_API_URL,
    userName: 'buddy_test_bot',
    logger,
  };
  return env.WHATSAPP_API_URL === fakeWhatsAppOrigin
    ? new LocalWhatsAppAdapter(config)
    : createWhatsAppAdapter(config);
}
