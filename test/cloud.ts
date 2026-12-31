// Runs the Cloudflare version on Cloudflare's own runtime, on this machine,
// against a pretend Vibed that keeps going when the app is killed.
//   node test/cloud.ts <path to wrangler.js>
// Three copies run side by side. In one the time runs out with nobody looking.
// One is killed while a card is on, one halfway through switching it on.
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, writeFileSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { words } from '../public/shared/words.js';
import { randomId } from '../src/keys.ts';
import { standin } from '../src/vibed/standin.ts';
import { Person } from './helpers.ts';

const wrangler = resolve(process.argv[2] ?? 'node_modules/wrangler/bin/wrangler.js');
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, ok: () => boolean | Promise<boolean>, ms = 90_000) => {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error(`waited too long for: ${what}`);
    await wait(50);
  }
};

async function stage(port: number) {
  const bank = standin();
  let hang = false;
  const locks: { frozen: boolean; at: number }[] = [];
  const server = serve({
    port: port + 1,
    fetch: async (request) => {
      const body = request.method === 'POST' ? await request.text() : undefined;
      const answer = await bank.fetch(request.url, { method: request.method, headers: request.headers, ...(body === undefined ? {} : { body }) });
      const turn = /\/(un)?freeze$/.exec(new URL(request.url).pathname);
      if (turn) locks.push({ frozen: !turn[1], at: Date.now() });
      // Vibed did it, but the answer never arrives.
      if (turn?.[1] && hang) await wait(30_000);
      return answer;
    },
  });
  const dir = mkdtempSync(join(tmpdir(), 'sk-'));
  for (const d of ['worker', 'src', 'views', 'public', 'dist', 'node_modules/hono', 'node_modules/qrcode-generator', 'package.json', 'wrangler.jsonc']) cpSync(d, join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'worker/.dev.vars'), `VIBED_API_KEY=vbd_test_local\nVIBED_API_BASE=http://127.0.0.1:${port + 1}/api/v1\nWINDOW_MINUTES=1\n`);

  let child: ChildProcess;
  let log = '';
  const base = `http://127.0.0.1:${port}`;
  const up = async () => {
    let gone = false;
    child = spawn(process.execPath, [wrangler, 'pages', 'dev', 'dist', '-c', 'wrangler.jsonc', '-c', 'worker/wrangler.jsonc', '--port', String(port), '--inspector-port', String(port + 2), '--persist-to', join(dir, 'state')], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } });
    log = '';
    child.on('exit', () => (gone = true));
    child.stdout!.on('data', (d) => (log += d));
    child.stderr!.on('data', (d) => (log += d));
    await until('the site to answer', () => gone ? Promise.reject(new Error('it stopped')) : fetch(`${base}/healthz`).then((r) => r.ok, () => false), 60_000).catch((e) => { throw new Error(`${e.message}\n${log}`); });
  };
  /** No goodbye: the whole process tree goes at once. */
  const kill = () => {
    if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
    else child.kill('SIGKILL');
  };
  const call = async (who: Person | null, path: string, body?: unknown) => {
    const r = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { ...(who?.token ? { authorization: `Bearer ${who.token}` } : {}), 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const text = await r.text();
    if (!r.ok) throw new Error(`${path} ${r.status} ${text.slice(0, 300)}`);
    return text.startsWith('{') ? JSON.parse(text) : text;
  };
  await up();

  const ada = new Person('Ada');
  const bola = new Person('Bola');
  const g = { id: randomId(16), name: 'Hack team' };
  ada.token = (await call(null, '/api/groups', { id: g.id, name: g.name, keys: 2, opener: 'Ada', key: ada.key, practice: false, sig: ada.sign(words.open(g, 'Ada', 2)) })).token;
  const request = randomId();
  bola.token = (await call(null, `/api/groups/${g.id}/join`, { key: bola.key, name: 'Bola', request, sig: bola.sign(words.join(g, 'Bola', request)) })).token;
  await call(ada, `/api/groups/${g.id}/answer`, { request, yes: true, sig: ada.sign(words.answerJoin(g, { id: request, name: 'Bola', key: bola.key }, true)) });
  const money = await call(ada, `/api/groups/${g.id}/money`, { cents: 5000 });
  await call(ada, `/api/groups/${g.id}/money/${money.id}/pretend`, {});
  const card = () => [...bank.cards.values()][0]!;
  await until('the new card to lock', () => card().frozen);

  const open = async () => {
    const buy = { id: randomId(), what: 'Claude Pro', where: 'claude.ai', cents: 2000, byName: 'Ada' };
    await call(ada, `/api/groups/${g.id}/ask`, { request: buy.id, what: buy.what, where: buy.where, cents: buy.cents, sig: ada.sign(words.ask(g, buy)) });
    await call(ada, `/api/groups/${g.id}`);
    await call(bola, `/api/groups/${g.id}/answer`, { request: buy.id, yes: true, sig: bola.sign(words.answerBuy(g, buy, true)) });
    await until('the card to switch on', () => !card().frozen);
    return locks.at(-1)!.at;
  };
  return { log: () => log, up, kill, open, card, call, ada, g, locks, hang: (on: boolean) => (hang = on), close: () => { kill(); server.close(); } };
}

async function nobodyLooking() {
  const s = await stage(8811);
  const on = await s.open();
  await until('the lock', () => s.card().frozen);
  const took = (s.locks.at(-1)!.at - on) / 1000;
  s.close();
  assert.ok(took >= 58 && took < 65, `locked after ${took} s`);
  return `a 60 s window with nobody looking locked after ${took.toFixed(1)} s`;
}

async function killedWhileOn(port = 8831) {
  const s = await stage(port);
  await s.open();
  await until('the app to know it is on', async () => (await s.call(s.ada, `/api/groups/${s.g.id}`)).card.lock === 'on');
  s.kill();
  await wait(63_000);
  assert.equal(s.card().frozen, false, 'nothing was running, so it should still be on');
  const from = Date.now();
  await s.up();
  await until('the lock after a restart', () => s.card().frozen, 20_000).catch(async (error) => {
    await until('any lock at all', () => s.card().frozen, 60_000).catch(() => {});
    throw new Error(`${error.message}; frozen now: ${s.card().frozen}, ${Date.now() - from} ms after starting\n${s.log()}`);
  });
  s.close();
  return `killed while on, back after the time was up: locked ${((s.locks.at(-1)!.at - from) / 1000).toFixed(1)} s after starting again (start included)`;
}

async function killedHalfway() {
  const s = await stage(8851);
  s.hang(true);
  await s.open();
  s.kill();
  s.hang(false);
  const from = Date.now();
  await s.up();
  await until('the lock after dying mid-switch', () => s.card().frozen, 90_000);
  const { card, requests } = await s.call(s.ada, `/api/groups/${s.g.id}`);
  const said = `killed halfway through switching on: locked ${((s.locks.at(-1)!.at - from) / 1000).toFixed(1)} s after starting again, page says "${card.lock}", request "${requests[0]?.state ?? 'done'}"`;
  s.close();
  return said;
}

// `restart` runs only the restart, three times over.
const jobs = process.argv[3] === 'restart' ? [8831, 8841, 8851].map(killedWhileOn) : [nobodyLooking(), killedWhileOn(), killedHalfway()];
const results = await Promise.allSettled(jobs);
for (const r of results) console.log(r.status === 'fulfilled' ? `ok   ${r.value}` : `BAD  ${r.reason?.stack ?? r.reason}`);
process.exit(results.every((r) => r.status === 'fulfilled') ? 0 : 1);
