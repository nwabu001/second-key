import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto';
import { fromBase58, offchainMessage, toBase58 } from '../public/shared/solana.js';

// The fixed bytes that turn a raw ed25519 key into the form Node reads.
const SPKI = Buffer.from('302a300506032b6570032100', 'hex');

export function isKey(key: unknown): key is string {
  return typeof key === 'string' && fromBase58(key, 32) !== null;
}

/** True only when `sig` is this key's signature on exactly these words. */
export function signedBy(key: string, words: string, sig: unknown): boolean {
  const raw = fromBase58(key, 32);
  const signature = typeof sig === 'string' ? fromBase58(sig, 64) : null;
  if (!raw || !signature) return false;
  try {
    const publicKey = createPublicKey({ key: Buffer.concat([SPKI, raw]), format: 'der', type: 'spki' });
    return verify(null, offchainMessage(words, raw), publicKey, signature);
  } catch {
    return false;
  }
}

export const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

export const randomId = (bytes = 12) => toBase58(randomBytes(bytes));

export function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
