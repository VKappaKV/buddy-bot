import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { connectBuddyMcp } from '../../src/agent/mcp.ts';
import { dayMs } from '../../src/calendar.ts';
import { createIntegrationEvidenceStore } from '../../src/integration/evidence/store.ts';
import { createTaskStore } from '../../src/task/store.ts';
import { applyD1Migrations, createD1TestDatabase } from '../d1-fixture.ts';

describe('Buddy private MCP session', () => {
  let fixture: Awaited<ReturnType<typeof createD1TestDatabase>>;

  beforeEach(async () => {
    fixture = await createD1TestDatabase('buddy-mcp');
    await applyD1Migrations(fixture.db, [
      '0010_integration_connections.sql',
      '0013_integration_resources.sql',
      '0014_integration_evidence.sql',
      '0019_tasks.sql',
    ]);
  });
  afterEach(async () => fixture.miniflare.dispose());

  it('only advertises the two reads and rejects arguments, unknown tools and empty owners', async () => {
    const { db } = fixture;
    await expect(connectBuddyMcp(db, ' ')).rejects.toThrow('Invalid MCP owner');
    const session = await connectBuddyMcp(db, 'ada');
    expect(session.tools.map(({ name }) => name)).toEqual(['tasks_open', 'integration_recent']);
    for (const { name, inputSchema } of session.tools) {
      expect(inputSchema).toEqual({ type: 'object', properties: {}, additionalProperties: false });
      await expect(session.call(name, { ownerId: 'bea' })).rejects.toThrow('MCP request rejected');
      await expect(session.call(name, { limit: 500 })).rejects.toThrow('MCP request rejected');
      expect(await session.call(name, {})).toEqual([]);
    }
    await expect(session.call('tasks_complete', {})).rejects.toThrow('MCP request rejected');
    await expect(session.call('constructor', {})).rejects.toThrow('MCP request rejected');
  });

  it('returns at most ten short open task titles for this owner, without identifiers or links', async () => {
    const { db } = fixture;
    const store = createTaskStore(db);
    const titles: Record<number, string> = {
      10: 'Appello\n cliente',
      9: 'https://private',
      8: 'nota '.repeat(80),
      7: 'ghp_private',
    };
    for (let i = 0; i < 13; i++) {
      await store.add({
        ownerId: i === 12 ? 'bea' : 'ada',
        taskId: `task-private-${i}`,
        commandId: `message-${i}`,
        createdAt: new Date(i * 1000).toISOString(),
        dueDate: '2026-12-03',
        title: titles[i] ?? `T${i}`,
      });
    }
    await store.complete({
      ownerId: 'ada',
      taskId: 'task-private-11',
      completedAt: '2026-12-02T10:00:00Z',
      commandId: 'done',
    });
    const session = await connectBuddyMcp(db, 'ada');
    const lines = await session.call('tasks_open', {});
    expect(lines).toHaveLength(10);
    expect(lines[0]).toBe('Appello cliente · scadenza 2026-12-03');
    expect(lines[1]).toBe('[titolo omesso] · scadenza 2026-12-03');
    expect(lines.every((line) => line.length <= 240)).toBe(true);
    expect(lines.join(' ')).not.toMatch(/private|message|T0|T11|T12/);
  });

  it('projects only recent evidence and rechecks owner, connection and selection on every call', async () => {
    const { db } = fixture;
    const now = Date.now();
    const store = createIntegrationEvidenceStore(db);
    for (const provider of ['github', 'linear'] as const) {
      const source = {
        provider,
        kind: provider === 'github' ? ('repository' as const) : ('team' as const),
        remoteId: 'private-source-id',
        parentId: null,
        label: 'private-source-name',
        accountId: 'private-account',
        connectionRevision: 1,
        selectionGeneration: 1,
        selectionRevision: 1,
      };
      await db
        .prepare(`INSERT INTO integration_connections
        (owner_id,provider,revision,selection_generation,account_id,account_name,status,
         credentials_ciphertext,credentials_iv,updated_at)
        VALUES ('ada',?,1,1,?,'Ada','connected','private-cipher','private-iv',1)`)
        .bind(provider, source.accountId)
        .run();
      await db
        .prepare(`INSERT INTO integration_resource_selections
        (owner_id,provider,kind,remote_id,selection_generation,label,selected_at)
        VALUES ('ada',?,?,?,1,?,1)`)
        .bind(provider, source.kind, source.remoteId, source.label)
        .run();
      const event = {
        id: 'private-event',
        occurredAt: now - (provider === 'github' ? 1000 : 2000),
        actorId: provider === 'github' ? source.accountId : null,
        action: provider === 'github' ? 'closed' : 'snapshot',
        objectId: 'private-issue',
        objectLabel: provider === 'github' ? 'Issue #12' : 'ENG-34',
        url: 'https://example.test/private',
      };
      expect(await store.appendEvent('ada', source, event, now)).toBe(true);
      expect(
        await store.appendEvent(
          'ada',
          source,
          {
            ...event,
            id: 'expired',
            occurredAt: now - 8 * dayMs,
          },
          now,
        ),
      ).toBe(true);
    }
    const session = await connectBuddyMcp(db, 'ada');
    const other = await connectBuddyMcp(db, 'bea');
    expect(await other.call('integration_recent', {})).toEqual([]);
    const lines = await session.call('integration_recent', {});
    expect(lines).toEqual([
      expect.stringContaining('GitHub · personale · closed · Issue #12'),
      expect.stringContaining('Linear · contesto · snapshot · ENG-34'),
    ]);
    expect(lines.join(' ')).not.toContain('private');
    await db.prepare("UPDATE integration_resource_selections SET removed_at=1 WHERE provider='linear'").run();
    expect(await session.call('integration_recent', {})).toEqual([lines[0]]);
    await db
      .prepare(`UPDATE integration_connections SET status='revoked',
      credentials_ciphertext=NULL, credentials_iv=NULL WHERE provider='github'`)
      .run();
    expect(await session.call('integration_recent', {})).toEqual([]);
  });

  it('distinguishes backend failure from empty results without leaking the underlying error', async () => {
    const { db } = fixture;
    const session = await connectBuddyMcp(db, 'ada');
    await db.prepare('DROP TABLE tasks').run();
    await expect(session.call('tasks_open', {})).rejects.toThrow(/^MCP read failed$/u);
  });
});
