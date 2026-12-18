/// <reference types="node" />
import { Buffer } from 'node:buffer';
import { timingSafeEqual as nativeTimingSafeEqual } from 'node:crypto';

export async function sha256Hex(input: string | BufferSource): Promise<string> {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  return Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex');
}

/** Native comparison requires equal byte lengths; malformed lengths are never equal. */
export function timingSafeEqual(left: Uint8Array, right: Uint8Array): boolean {
  return left.byteLength === right.byteLength && nativeTimingSafeEqual(left, right);
}

/** Decode the exact 32-byte hexadecimal signatures used by SHA-256 and HMAC-SHA-256. */
export function decodeSha256Hex(value: string): Uint8Array | null {
  if (value.length !== 64 || !/^[0-9a-f]{64}$/i.test(value)) return null;
  return new Uint8Array(Buffer.from(value, 'hex'));
}
