import { integrationProviders } from '../authorization.ts';
import { connectors, type IntegrationEnv } from '../connectors.ts';
import { providerName } from '../launch.ts';
import { createIntegrationEvidenceStore } from './store.ts';

function displayEvidenceText(value: string): string {
  return value
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .trim()
    .slice(0, 100);
}

export async function showIntegrationEvidence(
  env: IntegrationEnv,
  ownerId: string,
  args: string,
): Promise<string> {
  const text = args.trim();
  const page = text === '' ? 1 : Number(text);
  if (!Number.isSafeInteger(page) || page < 1 || page > 34 || (text && !/^\d+$/u.test(text)))
    return 'Usa /evidenze [pagina].';
  const store = createIntegrationEvidenceStore(env.DB);
  const config = await connectors(env);
  const [entries, sourcesByProvider, states] = await Promise.all([
    store.listEntries(ownerId, 100),
    Promise.all(
      integrationProviders.map((provider) => store.listSources(ownerId, provider, { order: 'display' })),
    ),
    Promise.all(integrationProviders.map((provider) => config?.grants.readStatus(ownerId, provider))),
  ]);
  const sources = sourcesByProvider.flat();
  const start = (page - 1) * 6;
  const rows = entries.slice(start, start + 6);
  const coverage = await Promise.all(
    sources.slice(start, start + 6).map(async (source) => {
      const progress = await store.readProgress(ownerId, source);
      const label = `${providerName(source.provider)} · ${displayEvidenceText(source.label)}`;
      if (progress.failure === 'reauth') return `${label} · ricollega il servizio`;
      if (progress.failure || progress.cursor) return `${label} · copertura parziale`;
      if (progress.watermark === null) return `${label} · import in attesa`;
      return `${label} · letture fino al ${new Date(progress.watermark).toISOString().slice(0, 10)} UTC`;
    }),
  );
  const linked = integrationProviders.flatMap((provider, index) =>
    states[index]?.status === 'reauth'
      ? [`${providerName(provider)} · ricollega con /collega ${provider}`]
      : [],
  );
  return [
    'Evidenze delle risorse seguite',
    ...rows.map(
      (entry) =>
        `${entry.attribution === 'personal' ? 'Attività personale' : 'Contesto'} · ${providerName(entry.provider)} · ${displayEvidenceText(entry.objectLabel)} · ${displayEvidenceText(entry.action)} · ${displayEvidenceText(entry.sourceLabel)} · ${new Date(entry.occurredAt).toISOString().slice(0, 10)} UTC`,
    ),
    ...(rows.length === 0 ? ['Nessuna evidenza in questa pagina.'] : []),
    ...(coverage.length ? ['Copertura indicativa delle letture', ...coverage] : []),
    ...linked,
    ...(entries.length > start + 6 || sources.length > start + 6
      ? [`Continua con /evidenze ${page + 1}`]
      : []),
  ].join('\n');
}
