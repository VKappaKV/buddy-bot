import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'vitest';
import { decodeEvidenceWebhook } from '../src/integration-evidence-webhook.ts';

const secret = 'fixture-webhook-secret';
const delivery = '234d1a4e-b617-4388-90fe-adc3633d6b72';
const teamId = 'c8921b3c-70ee-44f3-a224-6c8c0b878e62';
const issueId = '2174add1-f7c8-44e3-bbf3-2d60b5ea8bc9';
const userId = 'aacdca22-6266-4c0a-ab3c-8fa70a26765c';
const now = 1_676_056_940_500;
const sign = (body: string) => createHmac('sha256', secret).update(body).digest('hex');

function request(body: string, headers: Record<string, string>, method = 'POST'): Request {
  return new Request('https://example.test/webhook', {
    method,
    headers,
    body: method === 'POST' ? body : undefined,
  });
}

test('decodes an authentic Linear Issue webhook into metadata and documented user attribution', async () => {
  const body = JSON.stringify({
    action: 'update',
    type: 'Issue',
    createdAt: new Date(now - 1000).toISOString(),
    webhookTimestamp: now,
    actor: { type: 'user', id: userId },
    data: { id: issueId, identifier: 'ABC-17', teamId, title: 'ignored', description: 'ignored' },
    url: 'https://linear.app/acme/issue/ABC-17/details',
    secretContent: 'ignored',
  });
  const result = await decodeEvidenceWebhook(
    request(body, {
      'linear-signature': sign(body),
      'linear-timestamp': String(now),
      'linear-delivery': delivery,
      'linear-event': 'Issue',
    }),
    'linear',
    secret,
    now,
  );
  assert.equal(result.status, 'linear');
  if (result.status !== 'linear') return;
  assert.match(result.event.id, /^linear-webhook:[0-9a-f]{64}$/);
  assert.deepEqual(result, {
    status: 'linear',
    teamId,
    projectId: null,
    event: {
      id: result.event.id,
      occurredAt: now - 1000,
      actorId: userId,
      action: 'update',
      objectId: issueId,
      objectLabel: 'ABC-17',
      url: 'https://linear.app/acme/issue/ABC-17/details',
    },
  });
  assert.equal(JSON.stringify(result).includes('ignored'), false);
});

test('deduplicates the same signed issue change across different dispatch identities', async () => {
  const body = JSON.stringify({
    action: 'update',
    type: 'Issue',
    createdAt: new Date(now - 1000).toISOString(),
    webhookTimestamp: now,
    organizationId: 'org-1',
    actor: { type: 'user', id: userId },
    data: { id: issueId, teamId, projectId: null, updatedAt: '2023-02-22T00:00:00Z' },
  });
  const first = await decodeEvidenceWebhook(
    request(body, {
      'linear-signature': sign(body),
      'linear-timestamp': String(now),
      'linear-delivery': delivery,
      'linear-event': 'Issue',
    }),
    'linear',
    secret,
    now,
  );
  const secondDelivery = '775d1a4e-b617-4388-90fe-adc3633d6b72';
  const second = await decodeEvidenceWebhook(
    request(body, {
      'linear-signature': sign(body),
      'linear-timestamp': String(now),
      'linear-delivery': secondDelivery,
      'linear-event': 'Issue',
    }),
    'linear',
    secret,
    now + 1000,
  );
  assert.equal(first.status, 'linear');
  assert.equal(second.status, 'linear');
  if (first.status === 'linear' && second.status === 'linear') assert.equal(first.event.id, second.event.id);
});

test('treats automation actors as unattributed and rejects an invalid signature', async () => {
  const body = JSON.stringify({
    action: 'create',
    type: 'Issue',
    createdAt: new Date(now).toISOString(),
    webhookTimestamp: now,
    actor: { type: 'Integration', id: userId },
    data: { id: issueId, teamId, projectId: null },
    url: 'http://linear.app/ABC-17',
  });
  const headers = {
    'linear-signature': sign(body),
    'linear-timestamp': String(now),
    'linear-delivery': delivery,
    'linear-event': 'Issue',
  };
  const result = await decodeEvidenceWebhook(request(body, headers), 'linear', secret, now);
  assert.equal(result.status, 'linear');
  if (result.status === 'linear') assert.equal(result.event.actorId, null);
  assert.deepEqual(
    await decodeEvidenceWebhook(
      request(body, { ...headers, 'linear-signature': '00'.repeat(32) }),
      'linear',
      secret,
      now,
    ),
    { status: 'rejected', httpStatus: 401 },
  );
});

test('rejects stale Linear webhooks and ignores non-Issue event types', async () => {
  const body = JSON.stringify({
    action: 'create',
    type: 'Issue',
    createdAt: new Date(now).toISOString(),
    webhookTimestamp: now - 60_001,
    data: { id: issueId, teamId, projectId: null },
  });
  const headers = {
    'linear-signature': sign(body),
    'linear-timestamp': String(now - 60_001),
    'linear-delivery': delivery,
    'linear-event': 'Issue',
  };
  assert.deepEqual(await decodeEvidenceWebhook(request(body, headers), 'linear', secret, now), {
    status: 'rejected',
    httpStatus: 401,
  });
  const ignoredBody = JSON.stringify({ webhookTimestamp: now });
  assert.deepEqual(
    await decodeEvidenceWebhook(
      request(ignoredBody, {
        'linear-signature': sign(ignoredBody),
        'linear-timestamp': String(now),
        'linear-delivery': delivery,
        'linear-event': 'Comment',
      }),
      'linear',
      secret,
      now,
    ),
    { status: 'ignored' },
  );
  const mismatch = JSON.stringify({ type: 'Issue', webhookTimestamp: now });
  assert.deepEqual(
    await decodeEvidenceWebhook(
      request(mismatch, {
        'linear-signature': sign(mismatch),
        'linear-timestamp': String(now),
        'linear-delivery': delivery,
        'linear-event': 'Comment',
      }),
      'linear',
      secret,
      now,
    ),
    { status: 'ignored' },
  );
  const unsupported = JSON.stringify({ type: 'Comment', webhookTimestamp: now });
  assert.deepEqual(
    await decodeEvidenceWebhook(
      request(unsupported, {
        'linear-signature': sign(unsupported),
        'linear-timestamp': String(now),
        'linear-delivery': delivery,
        'linear-event': 'Comment',
      }),
      'linear',
      secret,
      now,
    ),
    { status: 'ignored' },
  );
});

test('accepts a signed GitHub Issue delivery only as a repository and installation wake signal', async () => {
  const body = JSON.stringify({
    action: 'opened',
    repository: { id: 12345, full_name: 'secret/private' },
    installation: { id: 67890 },
    issue: { title: 'private' },
  });
  const result = await decodeEvidenceWebhook(
    request(body, {
      'x-hub-signature-256': `sha256=${sign(body)}`,
      'x-github-delivery': delivery,
      'x-github-event': 'issues',
    }),
    'github',
    secret,
    now,
  );
  assert.deepEqual(result, { status: 'github', repositoryId: '12345', installationId: '67890' });
  assert.equal(JSON.stringify(result).includes('private'), false);
});

test('bounds the streamed body and checks request method', async () => {
  const oversize = 'x'.repeat(64 * 1024 + 1);
  assert.deepEqual(await decodeEvidenceWebhook(request(oversize, {}), 'github', secret, now), {
    status: 'rejected',
    httpStatus: 413,
  });
  assert.deepEqual(await decodeEvidenceWebhook(request('', {}, 'GET'), 'github', secret, now), {
    status: 'rejected',
    httpStatus: 405,
  });
});
