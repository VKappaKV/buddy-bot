import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { Miniflare } from 'miniflare';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { EvidenceSource } from '../src/integration-evidence.ts';
import { createIntegrationEvidenceStore } from '../src/integration-evidence-store.ts';
import { showIntegrationEvidence } from '../src/integrations.ts';

describe('integration evidence coverage pagination', () => {
  let mf: Miniflare;
  let db: Awaited<ReturnType<Miniflare['getD1Database']>>;
  const ownerId = 'coverage-owner';

  beforeEach(async () => {
    mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok") } }',
      d1Databases: { DB: 'integration-evidence-coverage' },
    });
    db = await mf.getD1Database('DB');
    for (const file of [
      '0010_integration_connections.sql',
      '0012_linear_refresh.sql',
      '0013_integration_resources.sql',
      '0014_integration_evidence.sql',
    ]) {
      const migration = await readFile(new URL(`../migrations/${file}`, import.meta.url), 'utf8');
      for (const statement of migration
        .split(';')
        .map((sql) => sql.trim())
        .filter(Boolean))
        await db.prepare(statement).run();
    }
    await db
      .prepare(`INSERT INTO integration_connections
        (owner_id,provider,revision,selection_generation,account_id,account_name,status,
         credentials_ciphertext,credentials_iv,updated_at)
        VALUES (?, 'github', 1, 1, 'acct-1', 'Ada', 'connected', 'cipher', 'iv', 1)`)
      .bind(ownerId)
      .run();
    for (const letter of 'abcdefg') {
      await db
        .prepare(`INSERT INTO integration_resource_selections
          (owner_id,provider,kind,remote_id,selection_generation,parent_id,label,selected_at,removed_at)
          VALUES (?, 'github', 'repository', ?, 1, 'install-1', ?, 1, NULL)`)
        .bind(ownerId, `repo-${letter}`, `acme/${letter}`)
        .run();
    }
  });
  afterEach(async () => mf.dispose());

  it('keeps coverage pages stable as cron records partial progress', async () => {
    const sources = await createIntegrationEvidenceStore(db).listSources(ownerId, 'github');
    expect(sources.map((source) => source.label)).toEqual([
      'acme/a',
      'acme/b',
      'acme/c',
      'acme/d',
      'acme/e',
      'acme/f',
      'acme/g',
    ]);
    const beforePageOne = await showIntegrationEvidence({ DB: db }, ownerId, '1');
    const beforePageTwo = await showIntegrationEvidence({ DB: db }, ownerId, '2');

    expect(
      await createIntegrationEvidenceStore(db).commitPage({
        ownerId,
        source: sources[0] as EvidenceSource,
        expectedVersion: 0,
        window: { from: 100, through: 200 },
        page: { events: [], nextCursor: 'resume-here' },
        now: 300,
      }),
    ).toBe(true);

    const afterPageOne = await showIntegrationEvidence({ DB: db }, ownerId, '1');
    const afterPageTwo = await showIntegrationEvidence({ DB: db }, ownerId, '2');
    expect(afterPageOne).toBe(beforePageOne.replace('import in attesa', 'copertura parziale'));
    expect(afterPageTwo).toBe(beforePageTwo);
    expect(afterPageOne).toContain('GitHub · acme/a · copertura parziale');
    expect(afterPageOne).not.toContain('GitHub · acme/a · letture fino');
    expect(afterPageTwo).toContain('GitHub · acme/g · import in attesa');
    expect((await createIntegrationEvidenceStore(db).listSources(ownerId, 'github'))[0]?.label).toBe(
      'acme/b',
    );
  });
});
