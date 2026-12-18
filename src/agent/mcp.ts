import { dayMs } from '../calendar.ts';
import { createIntegrationEvidenceStore } from '../integration/evidence/store.ts';
import { providerName } from '../integration/launch.ts';
import { createTaskStore } from '../task/store.ts';
import { sensitiveSnippet } from './text.ts';

const protocolVersion = '2025-11-25';
const limit = 10;
const inputSchema = { type: 'object', properties: {}, additionalProperties: false } as const;
const tools = [
  {
    name: 'tasks_open',
    description: 'Le ultime 10 attività personali ancora aperte, con eventuale scadenza.',
    inputSchema,
  },
  {
    name: 'integration_recent',
    description:
      'Fino a 10 eventi importati da GitHub e Linear negli ultimi 7 giorni. Copertura parziale. Solo quelli personali sono attribuibili alla persona.',
    inputSchema,
  },
] as const;

function taskTitle(value: string) {
  const title = value.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
  if (!title || sensitiveSnippet(title)) return '[titolo omesso]';
  return title.length > 200 ? title.slice(0, 199).replace(/[\uD800-\uDBFF]$/u, '') + '…' : title;
}

async function readTool(db: D1Database, ownerId: string, name: (typeof tools)[number]['name']) {
  if (name === 'tasks_open') {
    const tasks = await createTaskStore(db).list(ownerId, { status: 'open', limit });
    return tasks.map(({ title, dueDate }) =>
      dueDate ? `${taskTitle(title)} · scadenza ${dueDate}` : taskTitle(title),
    );
  }
  const now = Date.now();
  const entries = await createIntegrationEvidenceStore(db).listEntries(ownerId, limit);
  return entries
    .filter(({ occurredAt }) => occurredAt <= now && occurredAt >= now - 7 * dayMs)
    .map(({ provider, attribution, occurredAt, action, objectLabel }) => {
      // Linear can fall back to an internal UUID. Only pass recognizable issue labels.
      const label = provider === 'github' ? /^Issue #\d{1,16}$/u : /^[A-Z][A-Z0-9]{0,15}-\d{1,16}$/u;
      return [
        new Date(occurredAt).toISOString(),
        providerName(provider),
        attribution === 'personal' ? 'personale' : 'contesto',
        /^[a-z][a-z_]{0,31}$/u.test(action) ? action : 'evento',
        label.test(objectLabel) ? objectLabel : 'issue',
      ].join(' · ');
    });
}

type Message = {
  jsonrpc: '2.0';
  id?: number;
  method: string;
  params?: Record<string, unknown>;
};

// Private in-process JSON-RPC transport. One session per delegation. The owner
// comes from the authenticated channel and never from the model's arguments.
function backend(db: D1Database, ownerId: string) {
  let state: 'new' | 'initializing' | 'ready' = 'new';
  return async ({ jsonrpc, id, method, params }: Message) => {
    if (id === undefined) {
      if (state === 'initializing' && method === 'notifications/initialized') state = 'ready';
      return;
    }
    const fail = (code: number, message: string) => ({ jsonrpc, id, error: { code, message } });
    if (state === 'new' && method === 'initialize') {
      state = 'initializing';
      return {
        jsonrpc,
        id,
        result: {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'buddy-backend', version: '1' },
        },
      };
    }
    if (state !== 'ready') return fail(-32600, 'Invalid session state');
    if (method === 'tools/list') return { jsonrpc, id, result: { tools: structuredClone(tools) } };
    if (method !== 'tools/call') return fail(-32601, 'Unknown method');
    const tool = tools.find(({ name }) => name === params?.name);
    const args = params?.arguments;
    if (!tool || !args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length)
      return fail(-32602, 'Invalid tool or arguments');
    try {
      const lines = await readTool(db, ownerId, tool.name);
      return { jsonrpc, id, result: { content: lines.map((text) => ({ type: 'text', text })) } };
    } catch {
      return {
        jsonrpc,
        id,
        result: { isError: true, content: [{ type: 'text', text: 'Lettura non riuscita.' }] },
      };
    }
  };
}

export async function connectBuddyMcp(db: D1Database, ownerId: string) {
  if (!ownerId.trim() || ownerId.length > 200) throw new Error('Invalid MCP owner');
  const send = backend(db, ownerId);
  let sequence = 0;
  async function request(method: string, params?: Message['params']) {
    const id = ++sequence;
    const response = await send({ jsonrpc: '2.0', id, method, params });
    if (response?.id !== id || 'error' in response) throw new Error('MCP request rejected');
    return response.result;
  }
  const hello = await request('initialize', {
    protocolVersion,
    capabilities: {},
    clientInfo: { name: 'buddy-executor', version: '1' },
  });
  if (hello.protocolVersion !== protocolVersion || !hello.capabilities?.tools)
    throw new Error('MCP tools unavailable');
  await send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  const catalog = await request('tools/list');
  if (!catalog.tools) throw new Error('MCP catalog unavailable');
  return {
    tools: catalog.tools,
    async call(name: string, args: Record<string, unknown>): Promise<readonly string[]> {
      const result = await request('tools/call', { name, arguments: args });
      if (result.isError || !result.content) throw new Error('MCP read failed');
      return result.content.map(({ text }) => text);
    },
  };
}
