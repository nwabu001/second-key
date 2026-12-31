import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import {
  address, compileOffchainMessageEnvelope, getAddressCodec, getBase64Encoder, getCompiledTransactionMessageDecoder, getOffchainMessageEncoder,
  getTransactionDecoder, getBase58Codec,
} from '@solana/kit';
import { lineText, sealText, START } from '../public/shared/chain.js';
import { fromBase58, offchainMessage, toBase58 } from '../public/shared/solana.js';
import { sha256, signedBy } from '../src/keys.ts';
import { memoTransaction, readSealKey, Sealer } from '../src/seal.ts';
import { Person, world } from './helpers.ts';

test('base58 matches Solana’s own library', () => {
  const codec = getBase58Codec();
  for (let i = 0; i < 200; i++) {
    const bytes = new Uint8Array(randomBytes(32));
    if (i % 5 === 0) bytes.fill(0, 0, i % 7);
    const text = toBase58(bytes);
    assert.equal(text, codec.decode(bytes));
    assert.deepEqual(fromBase58(text, 32), bytes);
  }
  for (const bad of ['', '0OIl', 'abc', 'é'.repeat(40), '1'.repeat(200)]) assert.equal(fromBase58(bad, 32), null);
});

test('a member’s key is a valid Solana address', () => {
  assert.equal(address(new Person('Ada').key).length > 30, true);
  assert.equal(getAddressCodec().encode(address(new Person('Ada').key)).length, 32);
});

test('signed words are byte for byte Solana’s off-chain message, version 1', () => {
  const ada = new Person('Ada');
  const text = 'Second Key\nYes. I turn my key.\nBuy: Café crème ☕';
  const theirs = getOffchainMessageEncoder().encode({ version: 1, content: text, requiredSignatories: [{ address: address(ada.key) }] } as never);
  assert.deepEqual(new Uint8Array(offchainMessage(text, ada.raw)), new Uint8Array(theirs));
  assert.ok(compileOffchainMessageEnvelope);
});

test('signatures are checked strictly', () => {
  const ada = new Person('Ada');
  const sig = ada.sign('hello');
  assert.equal(signedBy(ada.key, 'hello', sig), true);
  assert.equal(signedBy(ada.key, 'hello ', sig), false);
  assert.equal(signedBy(new Person('Eve').key, 'hello', sig), false);
  for (const bad of [null, 7, '', 'x', {}, sig.slice(1)]) assert.equal(signedBy(ada.key, 'hello', bad), false);
});

const sealSecret = () => {
  const pair = generateKeyPairSync('ed25519');
  const seed = pair.privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(16);
  const pub = pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(12);
  return JSON.stringify([...seed, ...pub]);
};

test('the seal is a transaction Solana’s own library can read', async () => {
  const key = readSealKey(sealSecret());
  const blockhash = toBase58(randomBytes(32));
  const wire = memoTransaction(key, blockhash, sealText(12, 'a'.repeat(64)));
  const tx = getTransactionDecoder().decode(wire);
  assert.deepEqual(Object.keys(tx.signatures), [key.address]);
  const message = getCompiledTransactionMessageDecoder().decode(tx.messageBytes) as any;
  assert.deepEqual(message.staticAccounts, [key.address, 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr']);
  assert.deepEqual(message.header, { numSignerAccounts: 1, numReadonlySignerAccounts: 0, numReadonlyNonSignerAccounts: 1 });
  assert.equal(message.lifetimeToken, blockhash);
  assert.equal(new TextDecoder().decode(message.instructions[0].data), `second-key/1 12 ${'a'.repeat(64)}`);
  const { createPublicKey, verify } = await import('node:crypto');
  const pub = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), key.publicKey]), format: 'der', type: 'spki' });
  assert.equal(verify(null, tx.messageBytes as unknown as Uint8Array, pub, tx.signatures[address(key.address)] as unknown as Uint8Array), true);
});

test('a bad seal key is refused with a reason', () => {
  assert.throws(() => readSealKey('hello'), /SEAL_SECRET/);
  const broken = JSON.parse(sealSecret()) as number[];
  broken[40] = (broken[40]! + 1) % 256;
  assert.throws(() => readSealKey(JSON.stringify(broken)), /match/);
});

test('after the card locks, the last line is sealed, and only a confirmed seal shows', async () => {
  const sent: string[] = [];
  let down = true;
  const holder: { sealer?: Sealer } = {};
  const w = await world({
    sealer: (store) =>
      (holder.sealer = new Sealer({
        store, key: readSealKey(sealSecret()), cluster: 'devnet', pauseMs: 1,
        rpc: async (method, params) => {
          if (down) throw new Error('solana is down');
          if (method === 'getLatestBlockhash') return { value: { blockhash: toBase58(randomBytes(32)) } };
          if (method === 'sendTransaction') return (sent.push(params[0] as string), `sig${sent.length}`);
          return { value: [sent.length ? { err: null, confirmationStatus: 'confirmed' } : null] };
        },
      })),
  });
  const { g, ada } = await w.ready();
  await holder.sealer!.idle();
  assert.equal((await w.see(g, ada)).sealed, null);
  assert.equal(w.frozen(g), true);
  down = false;
  const { buy } = await w.askFor(g, ada);
  void buy;
  holder.sealer!.want(g.id);
  await holder.sealer!.idle();
  const { sealed } = await w.see(g, ada);
  const line = w.store.book(g.id).find((l) => l.n === sealed.n)!;
  assert.equal(sealed.hash, line.hash);
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(sent[0]!));
  assert.ok(Buffer.from(tx.messageBytes as unknown as Uint8Array).includes(sealText(line.n, line.hash)));
});

test('the book is one unbroken chain and every signature in it holds', async () => {
  const w = await world();
  const { g, ada, bola } = await w.ready();
  const { buy } = await w.askFor(g, ada);
  await w.see(g, ada);
  await w.answer(g, bola, buy);
  await w.settle(g);
  await w.shop(g, ada, 2000);
  const { body } = await w.call(bola, 'GET', `/api/groups/${g.id}/book`);
  let prev = START;
  for (const [i, line] of body.lines.entries()) {
    assert.equal(line.n, i + 1);
    assert.equal(line.prev, prev);
    assert.equal(line.hash, sha256(lineText(line)));
    if (line.sig) assert.equal(signedBy(line.who, line.words, line.sig), true);
    prev = line.hash;
  }
  assert.deepEqual(body.lines.map((l: any) => l.kind), [
    'opened', 'knocked', 'let_in_yes', 'let_in', 'card_made', 'money_in', 'locked', 'asked', 'buy_yes', 'on', 'spent', 'locked',
  ]);
});

test('a member’s browser can deliver a seal, but only the one we signed', async () => {
  const { deliverSeal } = await import('../public/js/seal.js');
  const w = await world({ env: { SEAL_SECRET: sealSecret(), SEAL_BY: 'visitor' } });
  const { g, ada } = await w.ready();
  const at = `/api/groups/${g.id}`;
  const { toSeal } = await w.see(g, ada);
  assert.ok(toSeal.n > 0);
  const blockhash = toBase58(new Uint8Array(32).fill(7));
  const post = (path: string) => async (body: unknown) => (await w.call(ada, 'POST', at + path, body)).body;

  const { tx } = await post('/seal')({ n: toSeal.n, blockhash });
  assert.equal((await w.call(ada, 'POST', `${at}/sealed`, { n: toSeal.n, blockhash, tx: toBase58(new Uint8Array(64).fill(9)) })).body.error.code, 'not_ours');
  assert.equal((await w.call(ada, 'POST', `${at}/seal`, { n: toSeal.n + 1, blockhash })).body.done, true);
  assert.equal((await w.call(ada, 'POST', `${at}/seal`, { n: toSeal.n, blockhash: 'x' })).body.error.code, 'bad_blockhash');
  assert.equal((await w.call(null, 'POST', `${at}/seal`, { n: toSeal.n, blockhash })).status, 403);
  assert.equal((await w.see(g, ada)).sealed, null);

  let sent = '';
  const solana = async (_: string, method: string, params: any[]) =>
    method === 'getLatestBlockhash' ? { value: { blockhash } }
    : method === 'sendTransaction' ? ((sent = params[0]), tx)
    : { value: [{ err: null, confirmationStatus: sent ? 'confirmed' : 'processed' }] };
  await deliverSeal(toSeal, post('/seal'), post('/sealed'), solana, 1);
  const { sealed, toSeal: left } = await w.see(g, ada);
  assert.equal(sealed.tx, tx);
  assert.equal(left, null);
  const line = w.store.book(g.id).find((l) => l.n === sealed.n)!;
  assert.ok(Buffer.from(sent, 'base64').includes(sealText(line.n, line.hash)));
});
