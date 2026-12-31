import { words } from '../shared/words.js';
import { call } from './api.js';
import { h, when } from './dom.js';
import { mountPanel } from './panel.js';
import { newId, newSeat } from './seat.js';
import { mountTill } from './till.js';

// Both sides of one group in one browser, so one person can see the whole
// thing. It's a real group with two real keys. Only the money is pretend.

const stage = document.querySelector('#stage');
const intro = document.querySelector('#intro');
const button = document.querySelector('#go');
const say = document.querySelector('#say');
const steps = document.querySelector('#steps');

async function setUp() {
  if (button.getAttribute('aria-busy') === 'true') return;
  button.setAttribute('aria-busy', 'true');
  try {
    say.textContent = 'Cutting two keys…';
    const id = newId(16);
    const group = { id, name: 'Hack team' };
    const [ada, bola] = await Promise.all([newSeat(`${id} a`, 'Ada'), newSeat(`${id} b`, 'Bola')]);
    const opened = await call('POST', '/api/groups', { body: { id, name: group.name, keys: 2, practice: true, opener: 'Ada', key: ada.key, sig: await ada.sign(words.open(group, 'Ada', 2)) } });
    ada.kept.token = opened.token;
    const request = newId();
    const joined = await call('POST', `/api/groups/${id}/join`, { body: { key: bola.key, name: 'Bola', request, sig: await bola.sign(words.join(group, 'Bola', request)) } });
    bola.kept.token = joined.token;
    await call('POST', `/api/groups/${id}/answer`, { token: ada.token, body: { request, yes: true, sig: await ada.sign(words.answerJoin(group, { id: request, name: 'Bola', key: bola.key }, true)) } });
    say.textContent = 'Vibed is making a test card with $50 on it. This takes about ten seconds, or longer when others are trying it too.';
    const paid = await call('POST', `/api/groups/${id}/money`, { token: ada.token, body: { cents: 5000 } });
    await call('POST', `/api/groups/${id}/money/${paid.id}/pretend`, { token: ada.token, body: {} });
    play(id, ada, bola);
  } catch (error) {
    say.textContent = error.message;
    button.removeAttribute('aria-busy');
  }
}

function play(groupId, ada, bola) {
  const phones = [ada, bola].map((seat, i) => {
    const panel = h('div', { 'data-lines': '6' });
    const el = h(`div.phone${i ? '.b' : '.a'}`, { id: i ? 'bola' : 'ada' }, h('p.owner', `${seat.name}’s phone`), panel);
    return { el, panel, seat };
  });
  const tillBox = h('div.counter', { id: 'shop' });
  const log = h('ol.log');
  intro.hidden = true;
  steps.hidden = false;
  stage.replaceChildren(phones[0].el, h('div.middle', tillBox, h('section.calls', h('h2', document.body.dataset.mode === 'copy' ? 'Calls to the copy' : 'Calls to Vibed'), log)), phones[1].el);
  const till = mountTill(tillBox, { groupId, token: () => ada.token });
  for (const [i, { panel, seat }] of phones.entries()) {
    mountPanel(panel, {
      seat, groupId, suggest: i === 0 ? { what: 'Claude Pro, one month', where: 'claude.ai', cost: '20.00', money: '20' } : { what: 'Team domain', where: 'namecheap.com', cost: '12.00', money: '10' },
      onState: i === 0 ? (state) => {
        till.see(state);
        log.replaceChildren(...[...state.calls].reverse().slice(0, 10).map((c) => h(`li${c.status >= 400 || !c.status ? '.bad' : ''}`, h('code', c.what), h('small', c.status || 'no answer', `, ${c.ms} ms, `, when(c.at)))));
        guide(state);
      } : undefined,
    });
  }
}

/** Which of the four steps have happened, read from the group itself. */
function guide(state) {
  const live = state.requests.some((r) => r.kind === 'buy');
  const on = !!state.card?.onFor;
  const bought = state.book.some((l) => l.kind === 'spent');
  const done = [state.stopped > 0, live || bought, on || bought, bought];
  let next = done.findIndex((d) => !d);
  if (next < 0) next = 4;
  [...steps.children].forEach((li, i) => {
    li.classList.toggle('done', !!done[i]);
    if (i === next) li.setAttribute('aria-current', 'step');
    else li.removeAttribute('aria-current');
  });
}

button.addEventListener('click', setUp);
if (location.hash === '#go') void setUp();
