import { clean, dollars, words } from '../shared/words.js';
import { call } from './api.js';
import { h } from './dom.js';
import { keepSeat, newId, newSeat } from './seat.js';

const form = document.querySelector('#open');
const say = document.querySelector('#say');
const button = form.querySelector('button[type=submit]');

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (button.getAttribute('aria-busy') === 'true') return;
  button.setAttribute('aria-busy', 'true');
  say.textContent = '';
  try {
    const data = new FormData(form);
    const id = newId(16);
    const name = clean(data.get('group'), 32);
    const opener = clean(data.get('opener'), 24);
    const keys = data.get('keys') === '3' ? 3 : 2;
    const seat = await newSeat(id, opener);
    // Find out before the group exists, not after, whether this browser can keep a key.
    if (!(await keepSeat(seat))) throw new Error('This browser won’t remember your key, so you’d lock yourself out. Use a normal window, not a private one.');
    const { token } = await call('POST', '/api/groups', { body: { id, name, opener, keys, key: seat.key, sig: await seat.sign(words.open({ id, name }, opener, keys)) } });
    seat.kept.token = token;
    await keepSeat(seat);
    location.assign(`/g/${id}`);
  } catch (error) {
    say.textContent = error.message;
    button.removeAttribute('aria-busy');
  }
});

// Live prices and counts. The page reads fine without them.
call('GET', '/api/prices').then((p) => {
  document.querySelector('#price-card').textContent = dollars(p.cardCents);
  document.querySelector('#price-load').textContent = `${p.percent}% + ${dollars(p.fixedCents)}`;
}).catch(() => {});

call('GET', '/api/stats').then((s) => {
  if (s.groups < 1) return;
  const item = (n, one, many) => h('li', h('b', n.toLocaleString('en')), n === 1 ? one : many);
  document.querySelector('#counts').replaceChildren(
    item(s.groups, 'group', 'groups'), item(s.people, 'person', 'people'), item(s.keysTurned, 'key turned', 'keys turned'),
    item(s.bought, 'purchase agreed', 'purchases agreed'), item(s.stopped, 'charge stopped', 'charges stopped'));
  document.querySelector('#counted').hidden = false;
}).catch(() => {});
