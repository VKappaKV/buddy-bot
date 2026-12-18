import { createHash } from 'node:crypto';
import { fileURLToPath, URL } from 'node:url';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { decodeSha256Hex, sha256Hex, timingSafeEqual } from '../src/crypto.ts';
import { decodeBase64Url, encodeBase64Url } from '../src/encoding.ts';
import { normalizeArea } from '../src/area.ts';

test('SHA-256 preserves UTF-8 strings and byte view boundaries', async () => {
  const expected = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  assert.equal(await sha256Hex('abc'), expected);
  assert.equal(await sha256Hex(new Uint8Array([0, 97, 98, 99, 0]).subarray(1, 4)), expected);
});

test('native timing-safe comparison handles views, mismatches and empty inputs', () => {
  assert.equal(timingSafeEqual(new Uint8Array([0, 1, 2]).subarray(1), new Uint8Array([1, 2])), true);
  assert.equal(timingSafeEqual(new Uint8Array([1]), new Uint8Array([2])), false);
  assert.equal(timingSafeEqual(new Uint8Array([1]), new Uint8Array([1, 2])), false);
  assert.equal(timingSafeEqual(new Uint8Array(), new Uint8Array()), true);
});

test('Base64URL preserves all byte values, URL alphabet and unpadded stored values', () => {
  const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
  const encoded = encodeBase64Url(bytes);
  assert.match(encoded, /^[A-Za-z0-9_-]+$/u);
  assert.deepEqual(decodeBase64Url(encoded), bytes);
  assert.equal(encodeBase64Url(new Uint8Array([251, 255])), '-_8');
  assert.deepEqual(decodeBase64Url('-_8='), new Uint8Array([251, 255]));
  assert.deepEqual(decodeBase64Url(''), new Uint8Array());
  assert.throws(() => decodeBase64Url('%invalid'));
});

test('area normalization preserves caller locale and collapses Unicode whitespace', () => {
  assert.equal(normalizeArea('  LAVORO\u00a0  Casa  ', 'en-US'), 'lavoro casa');
  assert.equal(normalizeArea(' I ', 'tr'), 'ı');
  assert.equal(normalizeArea(' I ', 'en-US'), 'i');
});

test('SHA-256 hexadecimal decoding accepts either case and rejects malformed signatures', () => {
  const hex = 'AB'.repeat(32);
  assert.deepEqual(decodeSha256Hex(hex), new Uint8Array(32).fill(171));
  assert.deepEqual(decodeSha256Hex(hex.toLowerCase()), new Uint8Array(32).fill(171));
  for (const invalid of ['', hex.slice(1), hex + '0', hex + '\n', 'x'.repeat(64), ' ' + hex, '0x' + hex]) {
    assert.equal(decodeSha256Hex(invalid), null);
  }
});

test('native encoders match stored formats for empty, offset and large byte sequences', async () => {
  const source = Uint8Array.from({ length: 262_145 }, (_, i) => i % 256);
  for (const bytes of [new Uint8Array(), source.subarray(9, 14), source]) {
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    const legacyEncoded = btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');
    assert.equal(encodeBase64Url(bytes), legacyEncoded);
    assert.deepEqual(decodeBase64Url(legacyEncoded), bytes);
    assert.equal(Object.getPrototypeOf(decodeBase64Url(legacyEncoded)), Uint8Array.prototype);
    assert.equal(await sha256Hex(bytes), createHash('sha256').update(bytes).digest('hex'));
  }
  assert.equal(await sha256Hex('caff\u00e8'), createHash('sha256').update('caff\u00e8').digest('hex'));
  assert.equal(Object.getPrototypeOf(decodeSha256Hex('ab'.repeat(32))), Uint8Array.prototype);
});

test('Base64URL decoder retains legacy padding, standard alphabet and rejection rules', () => {
  for (const value of ['-_8', '-_8=', '+/8=', 'YQ', 'YQ=', 'YQ==', 'YWJj', 'YWJj    ', '']) {
    const base64 = value.replaceAll('-', '+').replaceAll('_', '/');
    const legacy = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
    assert.deepEqual(
      decodeBase64Url(value),
      Uint8Array.from(legacy, (char) => char.charCodeAt(0)),
    );
  }
  for (const invalid of ['a', 'a===', '====', 'YQ===', 'YW!Jj', 'YWJj%', 'YWJj=', 'YWJj_']) {
    assert.throws(() => decodeBase64Url(invalid));
  }
});

test('native utility encoders and comparisons preserve formats in Workerd with nodejs_compat', async () => {
  const bundle = await build({
    stdin: {
      contents: `import { sha256Hex, decodeSha256Hex, timingSafeEqual } from './crypto.ts';
import { encodeBase64Url, decodeBase64Url } from './encoding.ts';
export default { async fetch() {
  const view = new Uint8Array([0, 251, 255, 0]).subarray(1, 3);
  let rejected = false;
  try { decodeBase64Url('YW!Jj'); } catch { rejected = true; }
  return Response.json({ encoded: encodeBase64Url(view), decoded: [...decodeBase64Url('-_8=')],
    hash: await sha256Hex('abc'), hex: [...decodeSha256Hex('ab'.repeat(32))],
    malformedHex: decodeSha256Hex('ab'.repeat(31)), rejected,
    equal: timingSafeEqual(view, new Uint8Array([251, 255])),
    unequal: timingSafeEqual(view, new Uint8Array([251])) });
} };`,
      resolveDir: fileURLToPath(new URL('../src', import.meta.url)),
    },
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    write: false,
    external: ['node:buffer', 'node:crypto'],
  });
  const runtime = new Miniflare({
    host: '127.0.0.1',
    modules: true,
    script: bundle.outputFiles[0].text,
    compatibilityDate: '2026-07-30',
    compatibilityFlags: ['nodejs_compat'],
  });
  try {
    const response = await runtime.dispatchFetch('https://buddy.test');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      encoded: '-_8',
      decoded: [251, 255],
      hash: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      hex: Array(32).fill(171),
      malformedHex: null,
      rejected: true,
      equal: true,
      unequal: false,
    });
  } finally {
    await runtime.dispose();
  }
});
