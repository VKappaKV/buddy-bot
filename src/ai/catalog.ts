import { cancelBody, readProviderBody, withinProviderDeadline } from '../provider-body.ts';
import { isModelId } from './routes.ts';

export const openRouterApi = 'https://openrouter.ai/api/v1';

export type CatalogModel = {
  id: string;
  context: number | null;
  input: number | null;
  output: number | null;
  request: number | null;
};

function price(value: unknown): number | null {
  if ((typeof value !== 'string' || value.trim() === '') && typeof value !== 'number') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export function parseCatalog(payload: unknown): CatalogModel[] {
  if (!payload || typeof payload !== 'object' || !('data' in payload) || !Array.isArray(payload.data))
    throw new Error('Catalogo OpenRouter non valido.');
  const result: CatalogModel[] = [];
  for (const { id, supported_parameters, context_length, pricing, architecture } of payload.data.filter(
    (item) => item && typeof item === 'object',
  )) {
    if (
      typeof id !== 'string' ||
      !isModelId(id) ||
      !Array.isArray(supported_parameters) ||
      !supported_parameters.includes('structured_outputs') ||
      !Array.isArray(architecture?.input_modalities) ||
      !architecture.input_modalities.includes('text') ||
      !Array.isArray(architecture?.output_modalities) ||
      !architecture.output_modalities.includes('text')
    )
      continue;
    result.push({
      id,
      context: Number.isSafeInteger(context_length) && context_length > 0 ? context_length : null,
      input: price(pricing?.prompt),
      output: price(pricing?.completion),
      request: pricing?.request === undefined ? 0 : price(pricing.request),
    });
  }
  return result;
}

export async function fetchCatalog(cancel?: AbortSignal) {
  const result = await withinProviderDeadline(10_000, async (deadline) => {
    const signal = cancel ? AbortSignal.any([deadline, cancel]) : deadline;
    const url = new URL(openRouterApi + '/models');
    url.search =
      'supported_parameters=structured_outputs&input_modalities=text&output_modalities=text&zdr=true';
    const response = await fetch(url, { signal, redirect: 'error' });
    if (!response.ok) {
      cancelBody(response.body);
      throw new Error(`Catalogo OpenRouter non disponibile (HTTP ${response.status}).`);
    }
    const bytes = await readProviderBody(response.body, 2 * 1024 * 1024, signal);
    if (!bytes) throw new Error('Catalogo OpenRouter vuoto o troppo grande.');
    return parseCatalog(JSON.parse(new TextDecoder().decode(bytes)));
  });
  if (!result) throw new Error('Il catalogo OpenRouter non ha risposto entro 10 secondi.');
  return result;
}
