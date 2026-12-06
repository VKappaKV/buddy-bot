import { isCalendarDay } from '../calendar.ts';
import type { D1Database } from '@cloudflare/workers-types';

export type Task = {
  id: string;
  ownerId: string;
  title: string;
  dueDate?: string;
  area?: string;
  createdAt: string;
  completedAt?: string;
};

export type TaskWriteResult = { status: 'written' | 'replay' | 'conflict' | 'invalid' };
export type TaskStore = {
  add(input: {
    ownerId: string;
    taskId: string;
    title: string;
    dueDate?: string;
    area?: string;
    createdAt: string;
    commandId: string;
  }): Promise<TaskWriteResult>;
  complete(input: {
    ownerId: string;
    taskId: string;
    completedAt: string;
    commandId: string;
  }): Promise<TaskWriteResult>;
  list(
    ownerId: string,
    options?: {
      status?: 'open' | 'completed' | 'all';
      limit?: number;
      offset?: number;
      area?: string;
      due?: { day: string; includeEarlierOrUndated?: boolean };
    },
  ): Promise<Task[]>;
};

/** Durable, owner-scoped personal tasks. Callers pass dates in the user's local calendar. */
function normalizeArea(area: string): string {
  return area.trim().replace(/\s+/gu, ' ').toLocaleLowerCase('en-US');
}

export function createTaskStore(db: Pick<D1Database, 'prepare'>): TaskStore {
  return {
    async add(input) {
      if (
        !input.ownerId.trim() ||
        !input.taskId.trim() ||
        !input.commandId.trim() ||
        !input.title.trim() ||
        !input.createdAt.trim() ||
        (input.dueDate !== undefined && !isCalendarDay(input.dueDate)) ||
        (input.area !== undefined && !normalizeArea(input.area))
      )
        return { status: 'invalid' };
      const write = await db
        .prepare(
          'INSERT INTO tasks (owner_id, task_id, title, due_date, area, created_at, create_command_id) SELECT ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM tasks WHERE owner_id=? AND completion_command_id=?) ON CONFLICT DO NOTHING',
        )
        .bind(
          input.ownerId,
          input.taskId,
          input.title.trim(),
          input.dueDate ?? null,
          input.area === undefined ? null : normalizeArea(input.area),
          input.createdAt,
          input.commandId,
          input.ownerId,
          input.commandId,
        )
        .run();
      if ((write.meta?.changes ?? 0) > 0) return { status: 'written' };
      const receipt = await db
        .prepare(
          'SELECT task_id, create_command_id, completion_command_id FROM tasks WHERE owner_id=? AND (create_command_id=? OR completion_command_id=?)',
        )
        .bind(input.ownerId, input.commandId, input.commandId)
        .first<{ task_id: string; create_command_id: string; completion_command_id: string | null }>();
      return receipt?.task_id === input.taskId &&
        receipt.create_command_id === input.commandId &&
        receipt.completion_command_id !== input.commandId
        ? { status: 'replay' }
        : { status: 'conflict' };
    },

    async complete(input) {
      if (
        !input.ownerId.trim() ||
        !input.taskId.trim() ||
        !input.commandId.trim() ||
        !input.completedAt.trim()
      )
        return { status: 'invalid' };
      const write = await db
        .prepare(
          'UPDATE tasks SET completed_at=?, completion_command_id=? WHERE owner_id=? AND task_id=? AND completed_at IS NULL AND NOT EXISTS (SELECT 1 FROM tasks WHERE owner_id=? AND create_command_id=?) AND NOT EXISTS (SELECT 1 FROM tasks WHERE owner_id=? AND completion_command_id=?)',
        )
        .bind(
          input.completedAt,
          input.commandId,
          input.ownerId,
          input.taskId,
          input.ownerId,
          input.commandId,
          input.ownerId,
          input.commandId,
        )
        .run();
      if ((write.meta?.changes ?? 0) > 0) return { status: 'written' };
      const receipt = await db
        .prepare(
          'SELECT task_id, create_command_id, completion_command_id FROM tasks WHERE owner_id=? AND (create_command_id=? OR completion_command_id=?)',
        )
        .bind(input.ownerId, input.commandId, input.commandId)
        .first<{ task_id: string; create_command_id: string; completion_command_id: string | null }>();
      return receipt?.task_id === input.taskId && receipt.completion_command_id === input.commandId
        ? { status: 'replay' }
        : { status: 'conflict' };
    },

    async list(ownerId, options = {}) {
      const limit = options.limit ?? 20;
      const offset = options.offset ?? 0;
      if (!ownerId.trim() || !Number.isInteger(limit) || limit < 1 || !Number.isInteger(offset) || offset < 0)
        return [];
      const status = options.status ?? 'open';
      const normalizedArea = options.area === undefined ? undefined : normalizeArea(options.area);
      if (options.area !== undefined && !normalizedArea) return [];
      const areaWhere = normalizedArea === undefined ? '' : 'AND area=?';
      const due = options.due;
      if (due && !isCalendarDay(due.day)) return [];
      const dueWhere = !due
        ? ''
        : due.includeEarlierOrUndated
          ? 'AND (due_date IS NULL OR due_date<=?)'
          : // Constrain both date keys of the index. They are constant for an exact-day read.
            'AND (due_date IS NULL)=0 AND due_date=?';
      const orderDue = due?.includeEarlierOrUndated ? 'due_date IS NULL, due_date, ' : '';
      const where =
        status === 'open'
          ? 'AND completed_at IS NULL'
          : status === 'completed'
            ? 'AND completed_at IS NOT NULL'
            : '';
      const rows = await db
        .prepare(
          `SELECT task_id, owner_id, title, due_date, area, created_at, completed_at FROM tasks WHERE owner_id=? ${where} ${areaWhere} ${dueWhere} ORDER BY ${orderDue}created_at DESC, task_id LIMIT ? OFFSET ?`,
        )
        .bind(
          ownerId,
          ...(normalizedArea === undefined ? [] : [normalizedArea]),
          ...(due ? [due.day] : []),
          Math.min(limit, 100),
          Math.min(offset, 10_000),
        )
        .all<{
          task_id: string;
          owner_id: string;
          title: string;
          due_date: string | null;
          area: string | null;
          created_at: string;
          completed_at: string | null;
        }>();
      return (rows.results ?? []).map((row) => ({
        id: row.task_id,
        ownerId: row.owner_id,
        title: row.title,
        ...(row.due_date === null ? {} : { dueDate: row.due_date }),
        ...(row.area === null ? {} : { area: row.area }),
        createdAt: row.created_at,
        ...(row.completed_at === null ? {} : { completedAt: row.completed_at }),
      }));
    },
  };
}
