// Solana's own formats, without a library: base58 keys and off-chain messages.
// A member's key is an ed25519 key, the same kind as a Solana wallet, and its
// public half written in base58 is a valid Solana address.

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function toBase58(/** @type {Uint8Array} */ bytes) {
  const digits = [];
  for (const byte of bytes) {
    let carry = byte;
    for (let i = 0; i < digits.length; i++) {
      carry += digits[i] << 8;
      digits[i] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  let out = '';
  for (const byte of bytes) {
    if (byte !== 0) break;
    out += '1';
  }
  for (let i = digits.length - 1; i >= 0; i--) out += ALPHABET[digits[i]];
  return out;
}

/** @returns {Uint8Array | null} null when the text is not base58 of `length` bytes */
export function fromBase58(/** @type {string} */ text, /** @type {number} */ length) {
  if (typeof text !== 'string' || text.length === 0 || text.length > length * 2) return null;
  const bytes = [];
  for (const char of text) {
    let carry = ALPHABET.indexOf(char);
    if (carry < 0) return null;
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i] * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  for (const char of text) {
    if (char !== '1') break;
    bytes.push(0);
  }
  return bytes.length === length ? Uint8Array.from(bytes.reverse()) : null;
}

const DOMAIN = Uint8Array.from([0xff, ...new TextEncoder().encode('solana offchain')]);

/**
 * Solana's off-chain message, version 1, for one signer: the signing domain,
 * the version, how many signers, the signer, then the text. The leading 0xff
 * can never start a transaction, so a signature on these words can't be used
 * to move anything.
 */
export function offchainMessage(/** @type {string} */ text, /** @type {Uint8Array} */ signer) {
  const body = new TextEncoder().encode(text);
  const out = new Uint8Array(DOMAIN.length + 2 + 32 + body.length);
  out.set(DOMAIN, 0);
  out[DOMAIN.length] = 1;
  out[DOMAIN.length + 1] = 1;
  out.set(signer, DOMAIN.length + 2);
  out.set(body, DOMAIN.length + 34);
  return out;
}
