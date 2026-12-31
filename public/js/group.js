import { clean, words } from '../shared/words.js';
import { call } from './api.js';
import { h } from './dom.js';
import { mountPanel } from './panel.js';
import { keepSeat, loadSeat, newId, newSeat } from './seat.js';
import { mountTill } from './till.js';

const root = document.querySelector('#group');
const groupId = location.pathname.split('/')[2];
const link = `${location.origin}/g/${groupId}`;

function gone() {
  root.replaceChildren(h('div.door', h('h1', 'This group isn’t here'), h('p', 'The link may be cut short. Ask for it again.'), h('a.big', { href: '/' }, 'Open your own group')));
}

async function start() {
  const seat = await loadSeat(groupId);
  if (seat?.token) return enter(seat);
  let door;
  try {
    ({ door } = await call('GET', `/api/groups/${groupId}`));
  } catch (error) {
    if (error.status === 404) return gone();
    root.replaceChildren(h('div.door', h('h1', 'Can’t reach the group'), h('p', error.message), h('button.big', { type: 'button', onclick: () => location.reload() }, 'Try again')));
    return;
  }
  knock(door);
}

/** Someone new, with the link and no key yet. */
function knock(door, note) {
  const name = h('input', { id: 'name', name: 'name', maxlength: 24, required: true, autocomplete: 'given-name', placeholder: 'The name they know you by' });
  const say = h('p.say', { role: 'status' }, note ?? '');
  const button = h('button.big', { type: 'submit' }, 'Cut my key and knock');
  root.replaceChildren(h('form.door', {
    onsubmit: async (event) => {
      event.preventDefault();
      if (button.getAttribute('aria-busy') === 'true') return;
      button.setAttribute('aria-busy', 'true');
      try {
        const mine = clean(name.value, 24);
        const seat = await newSeat(groupId, mine);
        const request = newId();
        const { token } = await call('POST', `/api/groups/${groupId}/join`, { body: { key: seat.key, name: mine, request, sig: await seat.sign(words.join(door, mine, request)) } });
        seat.kept.token = token;
        const kept = await keepSeat(seat);
        enter(seat, kept);
      } catch (error) {
        say.textContent = error.message;
        say.classList.add('bad');
        button.removeAttribute('aria-busy');
      }
    },
  },
  h('p.who', `${door.openedBy} opened a group`), h('h1', door.name),
  h('p', `They share one virtual card. It stays locked until ${door.keys} of them turn their keys.`),
  h('div.field', h('label', { for: 'name' }, 'Who are you?'), name), button, say,
  h('p.hint', 'Your key is made in this browser and stays here, so come back with this same browser. Someone inside has to let you in.')));
  name.focus();
}

function enter(seat, kept = true) {
  const panelRoot = h('div');
  const waitBox = h('div.door', { hidden: true });
  const extra = h('div');
  root.replaceChildren(waitBox, panelRoot);
  let till = null;
  const panel = mountPanel(panelRoot, {
    seat, groupId, inviteLink: link, onGone: gone,
    onState(state) {
      const inside = !!state.members;
      panelRoot.hidden = !inside;
      waitBox.hidden = inside;
      if (inside) {
        if (!till && state.mode !== 'live') {
          till = mountTill(extra, { groupId, token: () => seat.token });
        }
        till?.see(state);
        return;
      }
      const { door, waiting } = state;
      const refused = waiting?.state === 'done';
      const why = { refused: 'They said no this time.', removed: 'You’re no longer in this group.', withdrawn: 'You took your request back.', expired: 'Nobody answered in time.' }[waiting?.result];
      if (refused) {
        panel.stop();
        return knock(door, why);
      }
      waitBox.replaceChildren(...[h('p.who', door.name), h('h1', 'You’ve knocked'), h('p', `As soon as someone inside turns their key, this page opens. Tell ${door.openedBy} you’re here.`),
        kept ? null : h('p.warn', 'This browser won’t remember your key. Keep this page open, or use a normal window.')].filter(Boolean));
    },
  });
  panelRoot.querySelector('.left').append(extra);
  if (!kept) panel.say('This browser won’t remember your key. Keep this page open, or use a normal window.');
}

void start();
