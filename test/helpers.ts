import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { offchainMessage, toBase58 } from '../public/shared/solana.js';
import { words } from '../public/shared/words.js';
import { makeApp } from '../src/app.ts';
import { readConfig } from '../src/config.ts';
import { publicFiles, views } from '../src/files.ts';
import { Keeper } from '../src/keeper.ts';
import { nodeDb } from '../src/nodedb.ts';
import { randomId } from '../src/keys.ts';
import type { Sealer } from '../src/seal.ts';
import { Store } from '../src/store.ts';
import { Vibed } from '../src/vibed/client.ts';
import { standin } from '../src/vibed/standin.ts';

export class Person {
  name: string;
  key: string;
  raw: Uint8Array;
  token = '';
  #secret: KeyObject;
  constructor(name: string) {
    this.name = name;
    const pair = generateKeyPairSync('ed25519');
    this.raw = new Uint8Array(pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(12));
    this.key = toBase58(this.raw);
    this.#secret = pair.privateKey;
  }
  sign(text: string) {
    return toBase58(sign(null, offchainMessage(text, this.raw), this.#secret));
  }
}

export interface World extends Awaited<ReturnType<typeof world>> {}

export async function world(options: { mayOpen?: () => boolean; env?: Record<string, string>; windowMinutes?: number; sealer?: (store: Store) => Sealer } = {}) {
  let time = Date.parse('2026-12-28T09:00:00Z');
  const clock = () => time;
  const config = readConfig({ WINDOW_MINUTES: String(options.windowMinutes ?? 10), ...options.env });
  const bank = standin(clock);
  const store = new Store(nodeDb(null));
  const vibed = new Vibed({ base: 'http://standin/api/v1', key: 'vbd_test_x', fetch: bank.fetch, pauseMs: 1 });
  const sealer = options.sealer?.(store) ?? null;
  const keeper = new Keeper({ store, vibed, windowMs: config.windowMs, clock, sealer });
  const app = makeApp({ config, store, vibed, keeper, clock, holdMs: 30, views: views(), files: publicFiles(), ...(options.mayOpen ? { mayOpen: options.mayOpen } : {}) });

  const call = async (who: Person | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const response = await app.request(path, {
      method,
      headers: { ...(who?.token ? { authorization: `Bearer ${who.token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, headers: response.headers, body: text.startsWith('{') ? JSON.parse(text) : text } as { status: number; headers: Headers; body: any };
  };

  const open = async (opener: Person, name = 'Hack team', keys: 2 | 3 = 2, practice = false) => {
    const id = randomId(16);
    const made = await call(null, 'POST', '/api/groups', { id, name, keys, opener: opener.name, key: opener.key, practice, sig: opener.sign(words.open({ id, name }, opener.name, keys)) });
    if (made.status !== 201) throw new Error(JSON.stringify(made.body));
    opener.token = made.body.token;
    return { id, name };
  };
  type Ref = { id: string; name: string };
  const knock = async (g: Ref, who: Person) => {
    const request = randomId();
    const r = await call(null, 'POST', `/api/groups/${g.id}/join`, { key: who.key, name: who.name, request, sig: who.sign(words.join(g, who.name, request)) });
    if (r.status === 201) who.token = r.body.token;
    return { ...r, request };
  };
  const answerDoor = (g: Ref, voter: Person, who: { id: string; name: string; key: string }, yes = true, kind: 'let_in' | 'remove' = 'let_in') =>
    call(voter, 'POST', `/api/groups/${g.id}/answer`, { request: who.id, yes, sig: voter.sign(kind === 'let_in' ? words.answerJoin(g, who, yes) : words.answerRemove(g, who, yes)) });
  const letIn = async (g: Ref, who: Person, ...voters: Person[]) => {
    const { request } = await knock(g, who);
    for (const v of voters) {
      const r = await answerDoor(g, v, { id: request, name: who.name, key: who.key });
      if (r.status !== 200) throw new Error(JSON.stringify(r.body));
    }
  };
  const fund = async (g: Ref, who: Person, cents: number) => {
    const made = await call(who, 'POST', `/api/groups/${g.id}/money`, { cents });
    if (made.status !== 201) throw new Error(JSON.stringify(made.body));
    await call(who, 'POST', `/api/groups/${g.id}/money/${made.body.id}/pretend`);
    return made.body.id as string;
  };
  const askFor = async (g: Ref, who: Person, cents = 2000, what = 'Claude Pro', where = 'claude.ai') => {
    const buy = { id: randomId(), what, where, cents, byName: who.name };
    const r = await call(who, 'POST', `/api/groups/${g.id}/ask`, { request: buy.id, what, where, cents, sig: who.sign(words.ask(g, buy)) });
    return { ...r, buy };
  };
  const answer = (g: Ref, who: Person, buy: { id: string; what: string; where: string; cents: number; byName: string }, yes = true) =>
    call(who, 'POST', `/api/groups/${g.id}/answer`, { request: buy.id, yes, sig: who.sign(words.answerBuy(g, buy, yes)) });
  const see = async (g: Ref, who: Person) => (await call(who, 'GET', `/api/groups/${g.id}`)).body;
  const shop = (g: Ref, who: Person, cents: number, where = 'claude.ai') => call(who, 'POST', `/api/groups/${g.id}/shop`, { cents, where });
  /** The real state at the bank, not what the app believes. */
  const frozen = (g: Ref) => bank.cards.get(store.read(g.id)!.group.card!.id)!.frozen;
  const settle = (g: Ref) => keeper.tend(g.id);
  const later = async (ms: number, g?: Ref) => {
    time += ms;
    if (g) await keeper.tend(g.id);
  };

  /** Ada and Bola with a card holding $50. */
  const ready = async (keys: 2 | 3 = 2) => {
    const ada = new Person('Ada');
    const bola = new Person('Bola');
    const g = await open(ada, 'Hack team', keys);
    await letIn(g, bola, ada);
    await fund(g, ada, 5000);
    return { ada, bola, g };
  };

  return { app, store, vibed, keeper, bank, config, clock, call, open, knock, answerDoor, letIn, fund, askFor, answer, see, shop, frozen, settle, later, ready };
}
