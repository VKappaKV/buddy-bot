import { describe, expect, it, vi } from 'vitest';
import { showStatus, type StatusDependencies } from '../../src/diary/status-command.ts';

const db = {} as D1Database;
const day = (
  localDay: string,
  facts: StatusDependencies extends never
    ? never
    : Array<{
        type: 'activity' | 'progress' | 'commitment' | 'reflection';
        area?: string;
        description: string;
        sourceNoteId: string;
      }>,
) => ({ localDay, facts });
const dependencies = (
  days: ReturnType<typeof day>[],
  tasks: Array<{ id: string; title: string; area: string }>,
): StatusDependencies => ({
  readCurrentDays: vi.fn(async () => days),
  listOpenTasks: vi.fn(async (ownerId, area) =>
    tasks.filter((task) => task.area.toLowerCase() === area.toLowerCase()),
  ),
});

describe('STATUS command', () => {
  it('uses recent current evidence, recorded tasks, and week-over-week trend', async () => {
    const deps = dependencies(
      [
        day('2026-11-10', [
          { type: 'progress', area: 'Progetto', description: 'Bozza iniziale', sourceNoteId: 'old' },
        ]),
        day('2026-11-26', [
          { type: 'progress', area: 'Progetto', description: 'Revisione completata', sourceNoteId: 'new' },
          { type: 'commitment', area: 'Progetto', description: 'Inviare la bozza', sourceNoteId: 'commit' },
        ]),
      ],
      [{ id: '1', title: 'Rivedere capitolo', area: 'Progetto' }],
    );
    const result = await showStatus({
      db,
      ownerId: 'alice',
      area: 'Progetto',
      localDay: '2026-12-03',
      dependencies: deps,
    });
    expect(result).toContain('2026-11-26 · Revisione completata');
    expect(result).not.toContain('Inviare la bozza');
    expect(result).toContain('Impegni aperti registrati: Rivedere capitolo');
    expect(result).toContain('Tendenza recente');
    expect(deps.readCurrentDays).toHaveBeenCalledWith('alice', '2026-09-11', '2026-12-04');
  });

  it('requires progress evidence on two distinct days before reporting a trend', async () => {
    const deps = dependencies(
      [
        day('2026-11-26', [
          { type: 'progress', area: 'Progetto', description: 'Primo progresso', sourceNoteId: 'a' },
          { type: 'progress', area: 'Progetto', description: 'Altro progresso', sourceNoteId: 'b' },
        ]),
      ],
      [],
    );
    const result = await showStatus({
      db,
      ownerId: 'alice',
      area: 'Progetto',
      localDay: '2026-12-03',
      dependencies: deps,
    });
    expect(result).toContain('dati insufficienti');
  });

  it('does not compare zero counts when all progress falls outside the comparison windows', async () => {
    const deps = dependencies(
      [
        day('2026-09-10', [
          { type: 'progress', area: 'Progetto', description: 'Primo progresso', sourceNoteId: 'a' },
        ]),
        day('2026-09-12', [
          { type: 'progress', area: 'Progetto', description: 'Secondo progresso', sourceNoteId: 'b' },
        ]),
      ],
      [],
    );
    const result = await showStatus({
      db,
      ownerId: 'alice',
      area: 'Progetto',
      localDay: '2026-12-01',
      dependencies: deps,
    });
    expect(result).toContain('dati insufficienti');
    expect(result).not.toContain('pari');
  });

  it('counts progress on both exact comparison-window boundaries as sufficient', async () => {
    const deps = dependencies(
      [
        day('2026-10-07', [
          { type: 'progress', area: 'Progetto', description: 'Confine precedente', sourceNoteId: 'a' },
        ]),
        day('2026-11-04', [
          { type: 'progress', area: 'Progetto', description: 'Confine recente', sourceNoteId: 'b' },
        ]),
      ],
      [],
    );
    const result = await showStatus({
      db,
      ownerId: 'alice',
      area: 'Progetto',
      localDay: '2026-12-01',
      dependencies: deps,
    });
    expect(result).toContain('Tendenza recente');
    expect(result).toContain('ultime 4 settimane (1) rispetto alle 4 precedenti (1)');
  });

  it('does not present an older fact when only newer facts belong to another area', async () => {
    const deps = dependencies(
      [
        day('2026-11-01', [
          { type: 'progress', area: 'Lavoro', description: 'Risultato vecchio', sourceNoteId: 'stale' },
        ]),
        day('2026-11-28', [
          { type: 'progress', area: 'Casa', description: 'Risultato nuovo', sourceNoteId: 'new' },
        ]),
      ],
      [],
    );
    const result = await showStatus({
      db,
      ownerId: 'alice',
      area: 'Lavoro',
      localDay: '2026-12-03',
      dependencies: deps,
    });
    expect(result).toContain('Risultato vecchio');
    expect(result).not.toContain('Risultato nuovo');
  });

  it('labels sparse data and isolates owners', async () => {
    const deps = dependencies(
      [
        day('2026-12-01', [
          { type: 'progress', area: 'Studio', description: 'Primo passo', sourceNoteId: 'a' },
        ]),
      ],
      [],
    );
    const result = await showStatus({
      db,
      ownerId: 'bob',
      area: 'Studio',
      localDay: '2026-12-03',
      dependencies: deps,
    });
    expect(result).toContain('dati insufficienti');
    expect(deps.readCurrentDays).toHaveBeenCalledWith('bob', expect.any(String), expect.any(String));
    expect(deps.listOpenTasks).toHaveBeenCalledWith('bob', 'Studio', 20);
  });

  it('rejects invalid area and local day without reading data', async () => {
    const deps = dependencies([], []);
    expect(
      await showStatus({ db, ownerId: 'alice', area: ' ', localDay: '2026-02-30', dependencies: deps }),
    ).toContain('Usa /status');
    expect(deps.readCurrentDays).not.toHaveBeenCalled();
  });
});
