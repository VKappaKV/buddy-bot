import { createGithubOAuthClient, githubAuthorizationUrl } from '../github/oauth.ts';
import { createLinearOAuthClient, linearAuthorizationUrl } from '../linear/oauth.ts';
import { integrationOrigin, type IntegrationOAuthProvider } from './authorization.ts';
import { createIntegrationGrantStore, importIntegrationGrantKey } from './grant-store.ts';
import type { IntegrationProvider } from './launch.ts';

export type IntegrationEnv = {
  DB: D1Database;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_TOKEN?: string;
  BUDDY_INTEGRATIONS_ORIGIN?: string;
  BUDDY_TELEGRAM_MINI_APP?: string;
  BUDDY_INTEGRATION_GRANT_KEY?: string;
  BUDDY_GITHUB_CLIENT_ID?: string;
  BUDDY_GITHUB_CLIENT_SECRET?: string;
  BUDDY_GITHUB_APP_SLUG?: string;
  BUDDY_GITHUB_WEBHOOK_SECRET?: string;
  BUDDY_LINEAR_CLIENT_ID?: string;
  BUDDY_LINEAR_CLIENT_SECRET?: string;
  BUDDY_LINEAR_WEBHOOK_SECRET?: string;
};

export async function connectors(env: IntegrationEnv) {
  const origin = integrationOrigin(env.BUDDY_INTEGRATIONS_ORIGIN);
  const botToken = env.TELEGRAM_BOT_TOKEN || env.TELEGRAM_TOKEN;
  const app = env.BUDDY_TELEGRAM_MINI_APP;
  const validApp = app && /^[a-z0-9_]{5,32}(?:\/[a-z0-9_]{3,30})?$/iu.test(app) ? app : undefined;
  const key =
    env.BUDDY_INTEGRATION_GRANT_KEY && (await importIntegrationGrantKey(env.BUDDY_INTEGRATION_GRANT_KEY));
  if (!origin || !botToken || !validApp || !key) return null;

  const grants = createIntegrationGrantStore(env.DB, key);
  const providers: Partial<Record<IntegrationProvider, IntegrationOAuthProvider>> = {};
  const githubId = env.BUDDY_GITHUB_CLIENT_ID;
  const githubSecret = env.BUDDY_GITHUB_CLIENT_SECRET;
  const github =
    githubId && githubSecret
      ? createGithubOAuthClient({ clientId: githubId, clientSecret: githubSecret })
      : undefined;
  if (github && githubId) {
    providers.github = {
      authorizationUrl: (input) => githubAuthorizationUrl({ ...input, clientId: githubId }),
      async complete(input, signal) {
        const token = await github.exchangeCode(input, signal);
        const expiresAt = token.expiresIn === undefined ? null : Date.now() + token.expiresIn * 1_000;
        const identity = await github.readIdentity(token.accessToken, signal);
        return {
          accountId: identity.id,
          accountName: identity.name,
          credentials: { accessToken: token.accessToken, refreshToken: token.refreshToken, expiresAt },
        };
      },
    };
  }
  const linearId = env.BUDDY_LINEAR_CLIENT_ID;
  const linear = linearId
    ? createLinearOAuthClient({ clientId: linearId, clientSecret: env.BUDDY_LINEAR_CLIENT_SECRET })
    : undefined;
  if (linear && linearId) {
    providers.linear = {
      authorizationUrl: (input) => linearAuthorizationUrl({ ...input, clientId: linearId }),
      async complete(input, signal) {
        const token = await linear.exchangeCode(input, signal);
        const expiresAt = Date.now() + token.expiresInSeconds * 1_000;
        const identity = await linear.readIdentity(token.accessToken, signal);
        return {
          accountId: identity.id,
          accountName: identity.name,
          credentials: { accessToken: token.accessToken, refreshToken: token.refreshToken, expiresAt },
        };
      },
    };
  }
  return { origin, botToken, app: validApp, grants, providers, github, linear };
}
