export function normalizeArea(value: string, locale?: string): string {
  return value.trim().replace(/\s+/gu, ' ').toLocaleLowerCase(locale);
}
