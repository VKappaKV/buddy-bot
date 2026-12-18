import { ConsoleLogger } from 'chat';
import type { AiBudgetEnv } from '../ai/budget.ts';
import type { IntegrationEnv } from '../integration/connectors.ts';
import type { VoiceJob } from '../voice/job.ts';

export interface Env extends IntegrationEnv, AiBudgetEnv {
  BUDDY_OPENROUTER_API_KEY?: string;
  BUDDY_AGENT_MODEL?: string;
  BUDDY_AGENT_SOUL?: string;
  BUDDY_AGENT_MEMORY?: string;
  BUDDY_AI_ADMIN_PASSWORD?: string;
  DAILY_SUMMARIZER?: Fetcher;
  DIARY_INTENT_CLASSIFIER?: Fetcher;
  PILOT_VOICE_TRANSCRIBER?: Fetcher;
  BUDDY_STT_ACCOUNT_ID?: string;
  BUDDY_STT_API_TOKEN?: string;
  BUDDY_DIARY_TIME_ZONE?: string;
  BUDDY_BRIEFING_MORNING?: string;
  BUDDY_BRIEFING_EVENING?: string;
  TELEGRAM_USER?: string;
  TELEGRAM_PAIR_CODE?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  TELEGRAM_API_URL?: string;
  VOICE_QUEUE?: Queue<VoiceJob>;
  WHATSAPP_USER?: string;
  WHATSAPP_PAIR_CODE?: string;
  WHATSAPP_ACCESS_TOKEN?: string;
  WHATSAPP_PHONE_NUMBER_ID?: string;
  WHATSAPP_APP_SECRET?: string;
  WHATSAPP_VERIFY_TOKEN?: string;
  WHATSAPP_API_URL?: string;
}

export const logger = new ConsoleLogger('silent');
export const defaultDiaryTimeZone = 'Europe/Rome';
