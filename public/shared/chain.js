// The book is a chain: each line's hash covers the line before it, so a line
// can't be changed, dropped or slipped in later without breaking every hash
// after it. The server writes the chain and any member's browser can redo it.

/**
 * @typedef {object} Line
 * @property {number} n
 * @property {number} at
 * @property {string} kind
 * @property {string} data   JSON text, hashed exactly as stored
 * @property {string | null} who    the signer's key
 * @property {string | null} words  what they signed
 * @property {string | null} sig
 * @property {string} prev
 * @property {string} hash
 */

export const START = '0'.repeat(64);

/** The text whose SHA-256 is the line's hash. */
export function lineText(/** @type {Omit<Line, 'hash'>} */ line) {
  return JSON.stringify([line.n, line.at, line.kind, line.data, line.who, line.words, line.sig, line.prev]);
}

/** What goes on Solana when the book is sealed: a line number and its hash, no names. */
export function sealText(/** @type {number} */ n, /** @type {string} */ hash) {
  return `second-key/1 ${n} ${hash}`;
}
