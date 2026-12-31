// A seat is one person's place in one group: their key, and the session that
// lets this browser look. The secret half of the key is made here and stays
// here. Where the browser allows it, not even this page can read it back.

import { fromBase58, offchainMessage, toBase58 } from '../shared/solana.js';

const memory = new Map();

function openDatabase() {
  return new Promise((resolve) => {
    if (!globalThis.indexedDB) return resolve(null);
    try {
      const request = indexedDB.open('second-key', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('seats');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function store(mode, work) {
  const db = await openDatabase();
  if (!db) return undefined;
  return new Promise((resolve, reject) => {
    const request = work(db.transaction('seats', mode).objectStore('seats'));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function loadSeat(slot) {
  const kept = memory.get(slot) ?? (await store('readonly', (s) => s.get(slot)).catch(() => undefined));
  return kept ? new Seat(slot, kept) : null;
}

/** Keeps the seat for next time. False when this browser won't remember it (some private windows). */
export async function keepSeat(seat) {
  if (!(await openDatabase())) {
    memory.set(seat.slot, seat.kept);
    return false;
  }
  try {
    await store('readwrite', (s) => s.put(seat.kept, seat.slot));
    navigator.storage?.persist?.().catch(() => {});
    return true;
  } catch {
    memory.set(seat.slot, seat.kept);
    return false;
  }
}

export async function newSeat(slot, name) {
  try {
    const pair = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']);
    const key = toBase58(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
    return new Seat(slot, { name, key, secret: pair.privateKey, token: '' });
  } catch {
    // Older browsers can't make this kind of key themselves.
    const ed = await import('../vendor/noble-ed25519.js');
    const secret = ed.utils.randomSecretKey();
    return new Seat(slot, { name, key: toBase58(await ed.getPublicKeyAsync(secret)), secret, token: '' });
  }
}

export class Seat {
  constructor(slot, kept) {
    this.slot = slot;
    this.kept = kept;
  }
  get key() {
    return this.kept.key;
  }
  get name() {
    return this.kept.name;
  }
  get token() {
    return this.kept.token;
  }

  /** Signs these exact words in Solana's off-chain message format. */
  async sign(text) {
    const message = offchainMessage(text, fromBase58(this.key, 32));
    const { secret } = this.kept;
    if (secret instanceof Uint8Array) {
      const ed = await import('../vendor/noble-ed25519.js');
      return toBase58(await ed.signAsync(message, secret));
    }
    return toBase58(new Uint8Array(await crypto.subtle.sign('Ed25519', secret, message)));
  }
}

export async function checkSignature(key, text, sig) {
  const raw = fromBase58(key, 32);
  const signature = fromBase58(sig, 64);
  if (!raw || !signature) return false;
  const message = offchainMessage(text, raw);
  try {
    const publicKey = await crypto.subtle.importKey('raw', raw, 'Ed25519', false, ['verify']);
    return await crypto.subtle.verify('Ed25519', publicKey, signature, message);
  } catch {
    const ed = await import('../vendor/noble-ed25519.js');
    return ed.verifyAsync(signature, message, raw).catch(() => false);
  }
}

export const newId = (bytes = 12) => toBase58(crypto.getRandomValues(new Uint8Array(bytes)));
