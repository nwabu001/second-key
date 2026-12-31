// Walks one test card through its whole life at Vibed's real sandbox and says
// what fits and what doesn't. Run it once you have a vbd_test_ key, before you
// launch: the built-in copy was written from the reference, not from the real thing.
import { readConfig } from '../src/config.ts';
import { Vibed, VibedError } from '../src/vibed/client.ts';

const config = readConfig(process.env);
if (config.mode !== 'sandbox') {
  console.error('Put a vbd_test_ key in .env as VIBED_API_KEY first. This never runs with a live key.');
  process.exit(1);
}
const vibed = new Vibed({ base: config.vibedBase, key: config.vibedKey });
let bad = 0;

async function step<T>(name: string, work: () => Promise<T>, check: (value: T) => string | true): Promise<T | null> {
  const began = Date.now();
  try {
    const value = await work();
    const said = check(value);
    if (said !== true) bad++;
    console.log(`${said === true ? 'ok  ' : 'BAD '} ${name} (${Date.now() - began} ms)${said === true ? '' : `: ${said}`}`);
    return value;
  } catch (error) {
    bad++;
    console.log(`BAD  ${name}: ${error instanceof VibedError ? `${error.status} ${error.code} ${error.message}` : error}`);
    return null;
  }
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function paid(id: string) {
  for (let i = 0; i < 20; i++) {
    const p = await vibed.payment(id);
    if (p.state !== 'waiting' && p.state !== 'paid') return p;
    await wait(1000);
  }
  return vibed.payment(id);
}

const prices = await step('prices', () => vibed.prices(Date.now()), (p) => p.minCents <= 2000 || `the smallest load is ${p.minCents} cents`);
if (prices) console.log(`     card ${prices.cardCents} cents, load ${prices.percent}% + ${prices.fixedCents} cents`);

const first = await step('ask for a first payment', () => vibed.pay({ purpose: 'card', cents: 2000, groupId: 'preflight', label: 'Preflight' }, Date.now()), (p) => p.payCents > 2000 || `it asks for ${p.payCents} cents`);
if (first) {
  await step('pretend to pay it', () => vibed.pretendToPay(first.id), () => true);
  const done = await step('it completes with a card', () => paid(first.id), (p) => (p.state === 'done' && !!p.cardId) || `state ${p.state}, card "${p.cardId}"`);
  const id = done?.cardId;
  if (id) {
    await step('freeze', () => vibed.setLock(id, 'frozen'), (c) => c.frozen === true || `the card says frozen=${c.frozen}, status=${c.status}`);
    await step('a pretend shop is turned down', () => vibed.pretendToShop(id, 'Netflix', 1500), (r) => r.approved === false || 'it was approved');
    await step('unfreeze', () => vibed.setLock(id, 'open'), (c) => c.frozen === false || `the card says frozen=${c.frozen}, status=${c.status}`);
    await step('the number shows', () => vibed.secrets(id), (s) => !!(s.number || s.detailsUrl) || 'neither a number nor a link came back');
    await step('shop codes', () => vibed.codes(id), () => true);
    await step('a pretend shop is paid', () => vibed.pretendToShop(id, 'claude.ai', 500), (r) => r.approved || 'it was turned down');
    await wait(1500);
    const txs = await step('both show in the activity', () => vibed.transactions(id, Date.now()), (list) => {
      const spent = list.some((t) => t.ok && t.cents === -500);
      const stopped = list.some((t) => !t.ok && Math.abs(t.cents) === 1500);
      return (spent && stopped) || `spent ${spent}, stopped ${stopped}`;
    });
    for (const t of txs ?? []) console.log(`     ${t.ok ? 'ok      ' : 'declined'} ${String(t.cents).padStart(6)} ${t.where}${t.reason ? ` (${t.reason})` : ''}`);
    await step('the balance went down', () => vibed.card(id), (c) => c.cents === 1500 || `balance is ${c.cents} cents, expected 1500`);
    const more = await step('a second payment tops up the same card', () => vibed.pay({ purpose: 'topup', cardId: id, cents: 1000, groupId: 'preflight', label: 'Preflight' }, Date.now()), () => true);
    if (more) {
      await vibed.pretendToPay(more.id);
      await step('it lands on the same card', () => paid(more.id), (p) => (p.state === 'done' && p.cardId === id) || `state ${p.state}, card "${p.cardId}"`);
    }
    await step('leave it frozen', () => vibed.setLock(id, 'frozen'), (c) => c.frozen === true || 'still open');
  }
}
console.log(bad ? `\n${bad} step(s) don't fit. Show this to Claude before you launch.` : '\nEverything fits. You can launch.');
process.exit(bad ? 1 : 0);
