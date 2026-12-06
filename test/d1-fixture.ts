import { readFile, readdir } from 'node:fs/promises';
import { URL } from 'node:url';
import { Miniflare, type MiniflareOptions } from 'miniflare';

const workerScript = 'export default { fetch() { return new Response("ok") } }';
type Database = Awaited<ReturnType<Miniflare['getD1Database']>>;
type D1Options = Omit<MiniflareOptions, 'modules' | 'script' | 'd1Databases'>;

export async function createD1TestDatabase(databaseName: string, options: D1Options = {}) {
  const miniflare = createD1TestMiniflare(databaseName, options);
  return { miniflare, db: await miniflare.getD1Database('DB') };
}

export function createD1TestMiniflare(databaseName: string, options: D1Options = {}): Miniflare {
  return new Miniflare({
    ...options,
    modules: true,
    script: workerScript,
    d1Databases: { DB: databaseName },
  });
}

export async function d1MigrationStatements(names?: readonly string[]): Promise<string[]> {
  const migrations =
    names ??
    (await readdir(new URL('../migrations/', import.meta.url)))
      .filter((name) => /^\d+.*\.sql$/u.test(name))
      .sort();
  const files = await Promise.all(
    migrations.map((name) => readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8')),
  );
  return files.flatMap((sql) =>
    sql
      .split(';')
      .map((statement) => statement.trim())
      .filter(Boolean),
  );
}

export async function applyD1Migrations(db: Database, names?: readonly string[]): Promise<void> {
  for (const statement of await d1MigrationStatements(names)) await db.prepare(statement).run();
}
