import { lineText, sealText, START } from '../shared/chain.js';
import { checkSignature } from './seat.js';

const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha256 = async (text) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));

/**
 * Redo the whole book in this browser: every hash, every signature, and the
 * newest seal straight from Solana. Nothing here trusts the server's word.
 */
export async function checkBook(book, myKey, ask = askSolana) {
  let prev = START;
  let signatures = 0;
  let mine = 0;
  for (const [i, line] of book.lines.entries()) {
    if (line.n !== i + 1 || line.prev !== prev || line.hash !== (await sha256(lineText(line)))) {
      return { ok: false, at: i + 1, why: `Line ${i + 1} doesn’t fit the line before it. Someone changed the book.` };
    }
    if (line.sig !== null) {
      if (!(await checkSignature(line.who, line.words, line.sig))) {
        return { ok: false, at: line.n, why: `The signature on line ${line.n} doesn’t fit its words.` };
      }
      signatures++;
      if (line.who === myKey) mine++;
    }
    prev = line.hash;
  }
  const out = { ok: true, lines: book.lines.length, signatures, mine, seal: null };
  const seal = book.seals.at(-1);
  if (!seal || !book.rpc) return out;
  const line = book.lines[seal.n - 1];
  if (line?.hash !== seal.hash) return { ok: false, at: seal.n, why: `Line ${seal.n} isn’t the one that was sealed on Solana.` };
  let memo;
  try {
    memo = await ask(book.rpc, seal.tx);
  } catch {
    return { ...out, seal: { n: seal.n, checked: false } };
  }
  if (memo === null) return { ...out, seal: { n: seal.n, checked: false } };
  if (!memo.includes(sealText(seal.n, seal.hash))) return { ok: false, at: seal.n, why: `Solana holds a different seal for line ${seal.n}.` };
  return { ...out, seal: { n: seal.n, checked: true } };
}

/** The memo text of a transaction, or null when this server no longer has it. */
async function askSolana(rpc, tx) {
  const response = await fetch(rpc, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [tx, { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }] }),
  });
  const { result } = await response.json();
  if (!result) return null;
  return result.transaction.message.instructions.map((i) => (typeof i.parsed === 'string' ? i.parsed : '')).join('\n');
}
