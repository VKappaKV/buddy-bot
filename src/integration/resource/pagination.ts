import type { IntegrationProvider } from '../launch.ts';

const PAGE_SIZE = 16;
export const DISPLAY_LIMIT = 16;

export function tokens(args: string): string[] {
  return args.trim().split(/\s+/u).filter(Boolean);
}

export function pageNumber(value: string | undefined): number | null {
  if (value === undefined) return 1;
  if (!/^\d{1,6}$/u.test(value)) return null;
  const page = Number(value);
  return Number.isSafeInteger(page) && page >= 1 ? page : null;
}

export function githubCursor(path: string, page: number): string {
  const url = new URL(path, 'https://api.github.com');
  url.searchParams.set('page', String(page));
  url.searchParams.set('per_page', String(PAGE_SIZE));
  return url.toString();
}

export function githubNextPage(cursor: string | null, expectedPath: string): number | null {
  if (!cursor) return null;
  try {
    const url = new URL(cursor);
    if (url.protocol !== 'https:' || url.origin !== 'https://api.github.com' || url.pathname !== expectedPath)
      return null;
    if ([...url.searchParams.keys()].some((key) => key !== 'page' && key !== 'per_page')) return null;
    if (url.searchParams.getAll('page').length !== 1 || url.searchParams.getAll('per_page').length > 1)
      return null;
    const next = pageNumber(url.searchParams.get('page') ?? undefined);
    return next;
  } catch {
    return null;
  }
}

export function githubAppInstallLink(slug: string | undefined): string | null {
  if (!slug || !/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/iu.test(slug)) return null;
  return `https://github.com/apps/${encodeURIComponent(slug)}/installations/new`;
}

export function isProvider(value: string | undefined): value is IntegrationProvider {
  return value === 'github' || value === 'linear';
}

export function validId(value: string | undefined): value is string {
  return !!value && value.length <= 500 && !/\p{Cc}/u.test(value);
}

export function linearCursor(value: string | undefined): string | undefined | null {
  if (value === undefined) return undefined;
  try {
    const decoded = decodeURIComponent(value);
    if (!decoded || decoded.length > 500 || /\p{Cc}/u.test(decoded)) return null;
    return decoded;
  } catch {
    return null;
  }
}

export function encodedCursor(value: string): string {
  return encodeURIComponent(value);
}
