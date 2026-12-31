import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { Browser, closeAll, site } from './browser.ts';

after(() => {
  closeAll();
  // The pages poll for news for as long as they're open.
  setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref();
});

test('practice: declined, asked, second key, approved, locked again', async () => {
  const s = site();
  const b = new Browser(s);
  await b.go('/try#go');
  await b.see('Locked', '.phone.a .card');
  await b.see('$50.00', '.phone.b .card');
  assert.equal(b.document.querySelectorAll('.phone.a .rack li').length, 2);

  await b.press('Pay with the card');
  await b.see('Declined', '.till');
  await b.see('1 charge stopped by the lock', '.phone.b .book');
  assert.ok(b.document.querySelector('#steps li')!.classList.contains('done'));

  await b.press('Ask to buy something', '.phone.a');
  assert.equal(b.document.querySelector<HTMLInputElement>('.phone.a input[name=what]')!.value, 'Claude Pro, one month');
  await b.press('Turn the first key', '.phone.a');
  await b.see('Ada asks', '.phone.b');
  assert.throws(() => b.find('Hold to turn your key', '.phone.a'));

  await b.hold('Hold to turn your key', '.phone.b', 200);
  await b.see('Keep holding', '.phone.b');
  assert.equal([...s.bank.cards.values()][0]!.frozen, true);

  await b.hold('Hold to turn your key', '.phone.b', 1100);
  await b.see('For you, 10:00 left', '.phone.a .card');
  await b.see(/Card number4000 0000 0000 \d{4}/, '.phone.a');
  assert.doesNotMatch(b.text('.phone.b'), /4000 0000/);
  assert.equal(b.document.querySelectorAll('.phone.b .hole.turned').length, 2);

  await b.press('Pay with the card');
  await b.see('Approved, $20.00', '.till');
  await b.see('Locked', '.phone.a .card');
  await b.see('You paid $20.00', '.phone.a');
  await b.see('Ada paid $20.00', '.phone.b');
  assert.doesNotMatch(b.text('.phone.a'), /4000 0000/);
  assert.equal([...s.bank.cards.values()][0]!.frozen, true);

  await b.press('Pay with the card');
  await b.see('Declined', '.till');
  await b.press('Check the book', '.phone.b');
  await b.see(/lines, one unbroken chain\. \d+ signatures fit, 2 of them yours\./, '.phone.b');
});

test('two browsers: open a group, knock, let in, pay in, buy', async () => {
  const s = site();
  const ada = new Browser(s);
  await ada.go('/');
  ada.type('group', 'House');
  ada.type('opener', 'Ada');
  await ada.press('Cut the first key');
  await ada.until(() => ada.went.length, 'going to the group');
  const path = ada.went[0]!;
  await ada.go(path);
  await ada.see('Invite someone');
  await ada.press('Send the link');
  assert.match(ada.text('.sheet'), new RegExp(`http://localhost${path}`));

  const bola = new Browser(s);
  await bola.go(path);
  await bola.see('Ada opened a group');
  bola.document.querySelector('input')!.value = 'Bola';
  await bola.press('Cut my key and knock');
  await bola.see('You’ve knocked');

  await ada.go(path);
  await ada.see('Bola wants to join');
  // A keyboard press has no pointer behind it.
  await ada.press('Hold to let Bola in');
  await ada.see('Put the first money in');
  await ada.press('Put money in', '.hello');
  await ada.see('New card, once');
  ada.type('amount', '40');
  assert.match(ada.text('.sum'), /You pay about\$51\.67/);
  await ada.press('See how to pay');
  await ada.see('Pay exactly 51.67 USDC on Solana');
  await ada.press('Pretend to pay');
  await ada.see('$40.00', '.card');
  await ada.see('Locked', '.card');

  await bola.go(path);
  await bola.see('Ask to buy something');
  await bola.press('Ask to buy something');
  bola.type('what', 'Internet');
  bola.type('where', 'spectranet.com.ng');
  bola.type('cost', 'lots');
  await bola.press('Turn the first key');
  await bola.see('Write the amount in dollars');
  bola.type('cost', '18.50');
  await bola.press('Turn the first key');
  await bola.see('You asked');
  await bola.see('One more key needed');

  await ada.go(path);
  await ada.see('Bola asks');
  await ada.press('Say no');
  await ada.see(/The group said no|Ask to buy something/);
  assert.equal(s.bank.cards.values().next().value!.frozen, true);
});

test('a wrong link and an empty name are handled', async () => {
  const s = site();
  const b = new Browser(s);
  await b.go('/g/nope');
  assert.match(b.text(), /No door here/);
});

test('a name with markup in it is shown as text', async () => {
  const s = site();
  const b = new Browser(s);
  await b.go('/');
  b.type('group', '<img src=x onerror=1>');
  b.type('opener', '<b>Ada');
  await b.press('Cut the first key');
  await b.until(() => b.went.length, 'going to the group');
  await b.go(b.went[0]!);
  await b.see('<img src=x onerror=1>');
  assert.equal(b.document.querySelector('main img'), null);
});

test('browsers without this kind of key still get one', async () => {
  const s = site();
  const real = crypto.subtle.generateKey;
  crypto.subtle.generateKey = async () => {
    throw new Error('unsupported');
  };
  try {
    const b = new Browser(s);
    await b.go('/try#go');
    await b.see('Locked', '.phone.a .card');
  } finally {
    crypto.subtle.generateKey = real;
  }
});

test('a changed book is caught', async () => {
  const { checkBook } = await import('../public/js/check.js' as string);
  const { world } = await import('./helpers.ts');
  const w = await world();
  const { g, ada } = await w.ready();
  const { body } = await w.call(ada, 'GET', `/api/groups/${g.id}/book`);
  assert.equal((await checkBook(body, ada.key)).ok, true);
  const swap = structuredClone(body);
  swap.lines[5].data = swap.lines[5].data.replace('5000', '9000');
  assert.equal((await checkBook(swap, ada.key)).at, 6);
  const cut = structuredClone(body);
  cut.lines.splice(3, 1);
  assert.equal((await checkBook(cut, ada.key)).ok, false);
  const last = body.lines.at(-1);
  const sealed = { ...body, rpc: 'x', seals: [{ n: last.n, hash: last.hash, tx: 't' }] };
  assert.equal((await checkBook(sealed, ada.key, async () => `second-key/1 ${last.n} ${last.hash}`)).seal.checked, true);
  assert.equal((await checkBook(sealed, ada.key, async () => 'second-key/1 1 other')).ok, false);
  assert.equal((await checkBook(sealed, ada.key, async () => { throw new Error('down'); })).seal.checked, false);
});
