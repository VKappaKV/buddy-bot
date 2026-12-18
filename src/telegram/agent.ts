import { Actions, Button, Card, type CardElement } from 'chat';
import { escapeMarkdownV2 } from '@chat-adapter/telegram';
import { AiPaused } from '../ai/budget.ts';
import { claimTurn, memoryLimit, readContext, type MemoryItem } from '../agent/context.ts';
import { connectBuddyMcp } from '../agent/mcp.ts';
import { createAgentModel } from '../agent/model.ts';
import { runBuddy, type Outcome } from '../agent/run.ts';
import { sensitiveSnippet } from '../agent/text.ts';
import type { DiaryTextDecision } from '../diary/capture.ts';
import type { DiaryMessage } from '../diary/message.ts';
import type { ExecutionTrace } from '../execution-log.ts';
import { withinProviderDeadline } from '../provider-body.ts';
import type { Env } from '../runtime/env.ts';
import type { VoiceFence } from '../voice/fence.ts';

export function memoryCard(items: MemoryItem[]) {
  if (!items.length) return 'Non hai ancora confermato nessun ricordo.';
  return Card({
    title: [
      'I tuoi ricordi',
      ...items.map(({ excerpt }, index) => escapeMarkdownV2(index + 1 + '. ' + excerpt)),
    ].join('\n'),
    children: items.map(({ message_id }, index) =>
      Actions([Button({ id: 'memory-drop', label: 'Dimentica ' + (index + 1), value: message_id })]),
    ),
  });
}

function proposal(quote: string, id: string) {
  return Card({
    title: 'Vuoi che ricordi «' + escapeMarkdownV2(quote) + '»? Puoi scegliere entro 15 minuti.',
    children: [
      Actions([
        Button({ id: 'memory-keep', label: 'Ricorda', value: id }),
        Button({ id: 'memory-skip', label: 'Scarta', value: id }),
      ]),
    ],
  });
}

export async function routeAgent(
  env: Env,
  trace: ExecutionTrace,
  message: DiaryMessage,
  send: (reply: string | CardElement) => Promise<unknown>,
  voice?: VoiceFence,
): Promise<'save' | 'today' | 'clarify' | DiaryTextDecision> {
  const { DB: db, BUDDY_AGENT_SOUL: soul, BUDDY_AGENT_MEMORY: template } = env;
  const { memory, recent } = await readContext(db, message.userId);

  let outcome: Outcome;
  try {
    if (!soul?.trim() || !template?.trim() || !message.localDay || message.text.length > 16_000)
      throw new Error('Invalid agent input');
    const input = {
      message: message.text,
      localDay: message.localDay,
      memory: [template.trim(), ...memory.map((item) => '- ' + item.excerpt)].join('\n'),
      recent,
    };
    const result = await withinProviderDeadline(9_000, (signal) =>
      runBuddy(
        createAgentModel(env, trace, signal),
        soul,
        input,
        () => connectBuddyMcp(db, message.userId),
        trace,
      ),
    );
    if (!result) throw new Error('Agent deadline');
    outcome = result;
  } catch (error) {
    if (voice && error instanceof AiPaused) return { action: 'paused' };
    trace.status = 'error';
    outcome = {
      action: 'result',
      value:
        error instanceof AiPaused
          ? 'L’AI è in pausa. Non ho salvato il messaggio. Puoi usare /oggi e /attivita.'
          : 'Non sono riuscito a completare la richiesta. Non ho salvato il messaggio. Puoi riprovare?',
    };
  }

  const reply = async (
    value: string | CardElement,
    turn: Parameters<typeof claimTurn>[2] = { kind: 'done' },
  ): Promise<DiaryTextDecision> => {
    if (await claimTurn(db, message, turn, voice, Date.now(), memory))
      return { action: 'reply', send: () => send(value) };
    if (memory.length && (await claimTurn(db, message, { kind: 'done' }, voice)))
      return { action: 'reply', send: () => send('I ricordi sono cambiati. Puoi ripetere la richiesta?') };
    return { action: 'duplicate' };
  };
  switch (outcome.action) {
    case 'save':
    case 'today':
    case 'clarify':
      return (await claimTurn(db, message, { kind: outcome.action }, voice))
        ? outcome.action
        : { action: 'duplicate' };
    case 'chat':
      if (sensitiveSnippet(message.text) || sensitiveSnippet(outcome.value)) return reply(outcome.value);
      return reply(outcome.value, {
        kind: 'chat',
        excerpt: message.text.slice(0, 1000).replace(/[\uD800-\uDBFF]$/u, ''),
        answer: outcome.value,
      });
    case 'result':
      return reply(outcome.value);
    case 'memory':
      return reply(memoryCard(memory));
    case 'remember':
      if (memory.length >= memoryLimit)
        return reply('La memoria è piena. Chiedimi di mostrarti i ricordi per rimuoverne uno.');
      return reply(proposal(outcome.value, message.id), { kind: 'pending', excerpt: outcome.value });
  }
}
