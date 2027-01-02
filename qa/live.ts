// Buys on the live site as two people, and times what the real card does.
//   node --env-file=.env qa/live.ts <url> [wait]     "wait" switches a card on and leaves
//   node --env-file=.env qa/live.ts <url> check      reads afterwards what happened to it, whenever that is
import { readFileSync, writeFileSync } from 'node:fs';
import { words } from '../public/shared/words.js';
import { randomId } from '../src/keys.ts';
import { Vibed } from '../src/vibed/client.ts';
import { Person } from '../test/helpers.ts';

const site = process.argv[2]!;
const vibed = new Vibed({ base: 'https://vibed.cards/api/v1', key: process.env.VIBED_API_KEY! });
const t0 = Date.now();
const say = (m: string) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s  ${m}`);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const call = async (who: Person | null, path: string, body?: unknown) => {
  const r = await fetch(site + path, {
    method: body ? 'POST' : 'GET',
    headers: { ...(who?.token ? { authorization: `Bearer ${who.token}` } : {}), 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${path.replace(/groups\/\w+/, 'groups/…')} ${r.status} ${text.slice(0, 200)}`);
  return text.startsWith('{') ? JSON.parse(text) : text;
};

/** A reused card came with another payment, so find it by the last four digits the group sees. */
const reused = async (last4: string) => {
  const headers = { authorization: `Bearer ${process.env.VIBED_API_KEY}` };
  const { data } = (await (await fetch('https://vibed.cards/api/v1/cards?limit=200', { headers })).json()) as { data: { id: string }[] };
  for (const { id } of data) if ((await vibed.card(id)).last4 === last4) return id;
  throw new Error('Vibed has no card with those digits.');
};

const KEPT = 'qa/shots/left-on.json';
if (process.argv[3] === 'check') {
  const { group, token, card } = JSON.parse(readFileSync(KEPT, 'utf8'));
  const { lines } = await call({ token } as Person, `/api/groups/${group}/book`);
  const on = lines.find((l: any) => l.kind === 'on').at;
  console.log(`now: ${((Date.now() - on) / 1000).toFixed(0)} s after switching on`);
  for (const l of lines.filter((l: any) => l.at >= on)) console.log(`book: ${l.kind.padEnd(10)} ${((l.at - on) / 1000).toFixed(1)} s`);
  console.log('Vibed itself says frozen:', (await vibed.card(card)).frozen);
  process.exit(0);
}

const ada = new Person('Ada');
const bola = new Person('Bola');
const g = { id: randomId(16), name: 'Lock test' };
const at = `/api/groups/${g.id}`;
// Practice, so it never counts in the public numbers.
ada.token = (await call(null, '/api/groups', { id: g.id, name: g.name, keys: 2, opener: 'Ada', key: ada.key, practice: true, sig: ada.sign(words.open(g, 'Ada', 2)) })).token;
const rq = randomId();
bola.token = (await call(null, `${at}/join`, { key: bola.key, name: 'Bola', request: rq, sig: bola.sign(words.join(g, 'Bola', rq)) })).token;
await call(ada, `${at}/answer`, { request: rq, yes: true, sig: ada.sign(words.answerJoin(g, { id: rq, name: 'Bola', key: bola.key }, true)) });
const see = () => call(ada, at);
const money = await call(ada, `${at}/money`, { cents: 2500 });
await call(ada, `${at}/money/${money.id}/pretend`, {});
let v = await see();
say(`paid in: card ${v.card?.lock}, trouble ${v.trouble}`);
for (let i = 0; v.card?.lock !== 'locked' && i < 60; i++) {
  await wait(500);
  v = await see();
}
say(`new card ${v.card?.lock}, trouble ${v.trouble}`);

const buy = { id: randomId(), what: 'Fonts', where: 'fonts.com', cents: 1200, byName: 'Ada' };
await call(ada, `${at}/ask`, { request: buy.id, what: buy.what, where: buy.where, cents: buy.cents, sig: ada.sign(words.ask(g, buy)) });
await see();
await call(bola, `${at}/answer`, { request: buy.id, yes: true, sig: bola.sign(words.answerBuy(g, buy, true)) });
say('second key turned');
for (let i = 0; i < 40; i++) {
  v = await see();
  if (v.card.lock === 'on') break;
  if (i % 6 === 0) say(`card ${v.card.lock}, request ${v.requests[0]?.state}, trouble ${v.trouble}`);
  await wait(500);
}
say(`card ${v.card.lock}, trouble ${v.trouble}`);
for (const c of v.calls.slice(-8)) console.log('          ', c.what, c.status, `${c.ms} ms`);
await call(ada, `${at}/card`).then(
  (s) => say(`number shows: ${Object.entries(s).filter(([, x]) => String(x)).map(([k]) => k).join(', ')}`),
  (e) => say(`NUMBER REFUSED: ${e.message}`),
);

if (process.argv[3] !== 'wait') {
  const r = await call(ada, `${at}/shop`, { where: 'fonts.com', cents: 1200 });
  v = await see();
  say(`paid: approved ${r.approved}, card ${v.card.lock}`);
  for (let i = 0; !v.sealed && i < 30; i++) {
    await wait(1000);
    v = await see();
  }
  say(v.sealed ? `sealed on ${v.sealed.cluster}: line ${v.sealed.n}, https://explorer.solana.com/tx/${v.sealed.tx}?cluster=${v.sealed.cluster}` : 'not sealed');
} else {
  writeFileSync(KEPT, JSON.stringify({ group: g.id, token: ada.token, card: (await vibed.payment(money.id)).cardId || (await reused(v.card.last4)) }));
  say('left on, with no page open. Run this again with "check" once the ten minutes are over');
}
