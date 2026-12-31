import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Person, world } from './helpers.ts';

test('pages are served with strict headers', async () => {
  const w = await world();
  const g = await w.open(new Person('Ada'));
  for (const path of ['/', '/try', `/g/${g.id}`]) {
    const r = await w.call(null, 'GET', path);
    assert.equal(r.status, 200, path);
    const csp = r.headers.get('content-security-policy')!;
    assert.match(csp, /default-src 'none'/);
    assert.doesNotMatch(csp, /unsafe/);
    assert.doesNotMatch(String(r.body), /<script(?![^>]*src=)|style="|\{\{/, `${path} has inline code or an unfilled gap`);
  }
  assert.equal((await w.call(null, 'GET', '/g/nothing')).status, 404);
  assert.equal((await w.call(null, 'GET', '/api/nothing')).status, 404);
  assert.equal((await w.call(null, 'GET', '/../src/app.ts')).status, 404);
  assert.equal((await w.call(null, 'GET', '/healthz')).body.mode, 'copy');
});

test('bad requests get a plain answer, never a crash', async () => {
  const w = await world();
  const { g, ada } = await w.ready();
  for (const path of ['/api/groups', `/api/groups/${g.id}/join`, `/api/groups/${g.id}/ask`, `/api/groups/${g.id}/answer`, `/api/groups/${g.id}/money`, `/api/groups/${g.id}/shop`, `/api/groups/${g.id}/lock`, `/api/groups/${g.id}/remove`, `/api/groups/${g.id}/use`, `/api/groups/${g.id}/withdraw`]) {
    for (const bad of ['', '[]', 'null', '{"a"', '{}', '{"request":{},"key":7,"cents":"x","target":[]}']) {
      const r = await w.call(ada, 'POST', path, bad);
      assert.ok(r.status >= 400 && r.status < 500, `${path} ${bad} gave ${r.status}`);
      assert.ok(r.body.error.message.length > 5);
    }
  }
});

test('waiting for news answers as soon as something happens', async () => {
  const w = await world();
  const { g, ada } = await w.ready();
  const { rev } = await w.see(g, ada);
  assert.equal((await w.call(ada, 'GET', `/api/groups/${g.id}?rev=${rev}`)).status, 204);
  const waiting = w.call(ada, 'GET', `/api/groups/${g.id}?rev=${rev}`);
  await w.askFor(g, ada);
  const news = await waiting;
  assert.equal(news.status, 200);
  assert.equal(news.body.requests.length, 1);
});

test('the front page counts real groups and leaves practice out', async () => {
  const w = await world();
  await w.ready();
  const p = new Person('Ada');
  const q = new Person('Bola');
  const practice = await w.open(p, 'Practice', 2, true);
  await w.letIn(practice, q, p);
  await w.open(new Person('Alone'), 'Just me');
  await w.later(61_000);
  const { body } = await w.call(null, 'GET', '/api/stats');
  assert.deepEqual([body.groups, body.people], [1, 2]);
});

test('one address can’t open groups without end', async () => {
  const w = await world();
  for (let i = 0; i < 12; i++) await w.open(new Person('Ada'));
  await assert.rejects(w.open(new Person('Ada')), /slow_down/);
  await w.later(3600_000);
  await w.open(new Person('Ada'));
});

test('practice groups show their Vibed calls, with ids cut short', async () => {
  const w = await world();
  const ada = new Person('Ada');
  const g = await w.open(ada, 'Practice', 2, true);
  await w.fund(g, ada, 1000);
  const { calls } = await w.see(g, ada);
  assert.ok(calls.some((c: any) => c.what.startsWith('POST /payments')));
  assert.ok(calls.some((c: any) => /^POST \/cards\/card_t…\/freeze$/.test(c.what)), JSON.stringify(calls));
  assert.ok(calls.some((c: any) => /^POST \/sandbox\/payments\/pay_te…\/pay$/.test(c.what)), JSON.stringify(calls));
  const cardId = w.store.read(g.id)!.group.card!.id;
  assert.ok(!JSON.stringify(calls).includes(cardId));
});

test('our own groups from before the launch are left out of the counts', async () => {
  const w = await world({ env: { COUNT_FROM: '2026-12-28T10:00:00Z' } });
  await w.ready();
  await w.later(2 * 3600_000);
  assert.equal((await w.call(null, 'GET', '/api/stats')).body.groups, 0);
  await w.ready();
  await w.later(61_000);
  assert.equal((await w.call(null, 'GET', '/api/stats')).body.groups, 1);
});
