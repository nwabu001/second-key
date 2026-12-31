import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { sealText } from '../public/shared/chain.js';
import { fromBase58, toBase58 } from '../public/shared/solana.js';
import type { Store } from './store.ts';

// Sealing the book: after the card locks, the last line's number and hash go
// into a memo on Solana. The hash gives nothing away, but once it's there not
// even the person who runs this site can rewrite the lines before it.

const MEMO = fromBase58('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', 32)!;
const PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex');
const SPKI_HEAD = 12;

export interface SealKey {
  address: string;
  publicKey: Uint8Array;
  sign: (message: Uint8Array) => Uint8Array;
}

/** Reads a Solana key file's contents ([1,2,…] with 64 numbers) or its base58 form. */
export function readSealKey(secret: string): SealKey {
  const trimmed = secret.trim();
  const bytes = trimmed.startsWith('[') ? Uint8Array.from(JSON.parse(trimmed) as number[]) : fromBase58(trimmed, 64);
  if (!bytes || bytes.length !== 64) throw new Error('SEAL_SECRET should be a Solana key: 64 numbers in [ ], or base58.');
  const privateKey = createPrivateKey({ key: Buffer.concat([PKCS8, bytes.subarray(0, 32)]), format: 'der', type: 'pkcs8' });
  const publicKey = new Uint8Array(createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(SPKI_HEAD));
  if (Buffer.compare(publicKey, bytes.subarray(32)) !== 0) throw new Error('SEAL_SECRET’s two halves don’t match.');
  return { address: toBase58(publicKey), publicKey, sign: (message) => new Uint8Array(sign(null, message, privateKey)) };
}

/** A signed transaction with one memo in it, in Solana's wire format. */
export function memoTransaction(key: SealKey, blockhash: string, memo: string): Uint8Array {
  const data = new TextEncoder().encode(memo);
  if (data.length > 127) throw new Error('memo too long');
  const hash = fromBase58(blockhash, 32);
  if (!hash) throw new Error('bad blockhash');
  const message = Uint8Array.from([
    1, 0, 1, // one signer, none of them read-only, one read-only account (the program)
    2, ...key.publicKey, ...MEMO,
    ...hash,
    1, 1, 1, 0, data.length, ...data, // one instruction: program 1, account 0 signs, the memo
  ]);
  return Uint8Array.from([1, ...key.sign(message), ...message]);
}

/**
 * A seal ready to send, and the id it will have. The same line and blockhash
 * always give the same id, so when a browser says it delivered one, we can tell
 * it's ours without having kept anything.
 */
export function signSeal(key: SealKey, blockhash: string, n: number, hash: string): { wire: string; tx: string } {
  const wire = memoTransaction(key, blockhash, sealText(n, hash));
  return { wire: Buffer.from(wire).toString('base64'), tx: toBase58(wire.subarray(1, 65)) };
}

type Rpc = (method: string, params: unknown[]) => Promise<any>;

export function rpcTo(url: string): Rpc {
  return async (method, params) => {
    const response = await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const json = (await response.json()) as { result?: unknown; error?: { message?: string } };
    if (json.error || json.result === undefined) throw new Error(`solana ${method}: ${json.error?.message ?? response.status}`);
    return json.result;
  };
}

/** Seals books one at a time. If Solana is down nothing else waits for it, and the next lock tries again. */
export class Sealer {
  #store: Store;
  #key: SealKey;
  #rpc: Rpc;
  #wanted = new Set<string>();
  #working: Promise<void> | null = null;
  #pauseMs: number;
  readonly cluster: string;

  constructor(options: { store: Store; key: SealKey; rpc: Rpc; cluster: string; pauseMs?: number }) {
    this.#store = options.store;
    this.#key = options.key;
    this.#rpc = options.rpc;
    this.cluster = options.cluster;
    this.#pauseMs = options.pauseMs ?? 4000;
  }

  want(groupId: string) {
    this.#wanted.add(groupId);
    this.#working ??= this.#work().finally(() => (this.#working = null));
  }

  async idle() {
    await this.#working;
  }

  async #work() {
    while (this.#wanted.size) {
      const [id] = this.#wanted;
      this.#wanted.delete(id!);
      try {
        await this.#seal(id!);
      } catch (error) {
        console.error('seal', error instanceof Error ? error.message : error);
      }
    }
  }

  async #seal(id: string) {
    const last = this.#store.book(id, 1)[0];
    if (!last) return;
    const { value } = await this.#rpc('getLatestBlockhash', [{ commitment: 'confirmed' }]);
    const wire = memoTransaction(this.#key, value.blockhash, sealText(last.n, last.hash));
    const tx = await this.#rpc('sendTransaction', [Buffer.from(wire).toString('base64'), { encoding: 'base64' }]);
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setTimeout(r, this.#pauseMs));
      const status = (await this.#rpc('getSignatureStatuses', [[tx]])).value[0];
      if (status?.err) throw new Error('the memo was refused');
      if (status && status.confirmationStatus !== 'processed') {
        // Only a confirmed seal is shown.
        this.#store.addSeal(id, { n: last.n, hash: last.hash, tx, cluster: this.cluster, at: Date.now() });
        return;
      }
    }
    throw new Error('the memo was not confirmed in time');
  }
}
