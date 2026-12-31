import { clean, dollars, words } from '../shared/words.js';
import { call, follow } from './api.js';
import { checkBook } from './check.js';
import { h, svg, timeLeft, toCents, when } from './dom.js';
import { COLOURS, fob, hole, keySvg } from './keyart.js';
import { newId } from './seat.js';
import { deliverSeal } from './seal.js';
import { MOOD, tell } from './tell.js';

/**
 * One person's view of one group. The group page shows one of these and the
 * practice page shows two side by side, each with its own key.
 */
export function mountPanel(root, { seat, groupId, onState = () => {}, suggest = {}, inviteLink = null, onGone = () => {} }) {
  let state = null;
  let skew = 0;
  let offline = false;
  let holding = false;
  let stale = false;
  let secrets = null;
  let secretsFor = null;
  let sheet = null;
  let sealing = 0;
  const codes = new Map();

  const base = `/api/groups/${groupId}`;
  const say = h('p.say', { role: 'status', 'aria-live': 'polite' });
  const top = h('div.top');
  const sheetBox = h('div.sheet', { hidden: true });
  const main = h('div.main');
  const side = h('div.side');
  root.classList.add('panel');
  root.replaceChildren(h('div.left', top, say, sheetBox, main), side);

  // ---- doing things ----

  const complain = (text, bad = true) => {
    say.textContent = text;
    say.classList.toggle('bad', bad && !!text);
  };

  const send = (path, body) => call('POST', base + path, { token: seat.token, body });

  /** Runs one action: the button waits, and a problem is said in plain words. */
  const act = (button, work) => async (event) => {
    event?.preventDefault?.();
    const el = button instanceof Node ? button : event?.currentTarget;
    if (el?.getAttribute('aria-busy') === 'true') return;
    el?.setAttribute('aria-busy', 'true');
    complain('');
    try {
      await work(event);
    } catch (error) {
      complain(error.message);
    } finally {
      el?.removeAttribute('aria-busy');
    }
  };

  const colourOf = (key) => Math.max(0, state.members.findIndex((m) => m.key === key));
  const group = () => state.group;

  const answer = async (r, yes) => {
    const text =
      r.kind === 'buy' ? words.answerBuy(group(), { ...r, byName: r.by }, yes)
      : r.kind === 'let_in' ? words.answerJoin(group(), { id: r.id, ...r.who }, yes)
      : words.answerRemove(group(), { id: r.id, ...r.who }, yes);
    await send('/answer', { request: r.id, yes, sig: await seat.sign(text) });
  };

  // ---- sheets: one form open at a time, untouched by news arriving ----

  const close = () => {
    sheet = null;
    sheetBox.hidden = true;
    sheetBox.replaceChildren();
    draw();
  };
  const show = (name, ...content) => {
    if (sheet === name) return close();
    sheet = name;
    complain('');
    sheetBox.replaceChildren(h('button.x', { type: 'button', 'aria-label': 'Close', onclick: close }, '×'), ...content.filter(Boolean));
    sheetBox.hidden = false;
    draw();
    sheetBox.querySelector('input, button.big')?.focus({ preventScroll: true });
    sheetBox.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  };

  const field = (label, props, hint) => {
    const id = `f-${newId(5)}`;
    return h('div.field', h('label', { for: id }, label), h('input', { id, autocomplete: 'off', ...props }), hint && h('p.hint', hint));
  };

  const askSheet = () => {
    const what = field('What is it?', { name: 'what', maxlength: 60, required: true, placeholder: 'Claude Pro, one month', value: suggest.what ?? '' });
    const where = field('Which shop or site?', { name: 'where', maxlength: 60, required: true, placeholder: 'claude.ai', value: suggest.where ?? '' });
    const cost = field('Up to how much?', { name: 'cost', inputmode: 'decimal', required: true, placeholder: '20.00', value: suggest.cost ?? '' }, 'Add tax if the shop charges it.');
    const button = h('button.big', { type: 'submit' }, 'Turn the first key');
    show('ask', h('form', {
      onsubmit: act(button, async () => {
        const read = (f) => f.querySelector('input').value;
        const cents = toCents(read(cost));
        if (cents === null) throw new Error('Write the amount in dollars, like 20 or 20.50.');
        const buy = { id: newId(), what: clean(read(what), 60), where: clean(read(where), 60), cents, byName: state.me.name };
        await send('/ask', { request: buy.id, what: buy.what, where: buy.where, cents, sig: await seat.sign(words.ask(group(), buy)) });
        close();
        if (inviteLink) shareSheet(`I want to buy ${buy.what} (up to ${dollars(cents)}). Turn your key:`, 'Tell the others');
      }),
    }, h('h3', 'Ask to buy something'), what, where, cost, button));
  };

  const moneySheet = async () => {
    const p = await call('GET', '/api/prices');
    const first = !state.card;
    const amount = field('How much goes on the card?', { name: 'amount', inputmode: 'decimal', required: true, value: suggest.money ?? '20' });
    const input = amount.querySelector('input');
    const sum = h('dl.sum');
    const button = h('button.big', { type: 'submit' }, 'See how to pay');
    const add = () => {
      const cents = toCents(input.value) ?? 0;
      const fee = Math.round((cents * p.percent) / 100) + p.fixedCents;
      const row = (name, value, strong) => [h(strong ? 'dt.strong' : 'dt', name), h(strong ? 'dd.strong' : 'dd', value)];
      sum.replaceChildren(
        ...row('On the card', dollars(cents)),
        ...(first ? row('New card, once', dollars(p.cardCents)) : []),
        ...row(`Vibed’s loading fee, ${p.percent}% + ${dollars(p.fixedCents)}`, dollars(fee)),
        ...row('You pay about', dollars(cents + fee + (first ? p.cardCents : 0)), true),
      );
    };
    input.addEventListener('input', add);
    add();
    const others = state.members.filter((m) => m.key !== seat.key).map((m) => m.name);
    show('money', h('form', {
      onsubmit: act(button, async () => {
        const cents = toCents(input.value);
        if (cents === null) throw new Error('Write the amount in dollars, like 20 or 20.50.');
        await send('/money', { cents });
        close();
      }),
    }, h('h3', 'Put money in'), amount, sum,
      others.length ? h('p.hint', `Do you know everyone here? ${others.join(', ')}. Any ${state.group.keys} of you can spend what’s on the card.`) : null,
      h('p.hint', 'Money on the card can be spent, but this app can’t take it back off.'),
      button));
  };

  const shareSheet = (text, title) => {
    const url = inviteLink;
    const copy = h('button.quiet', { type: 'button', onclick: act(null, async () => {
      await navigator.clipboard.writeText(url);
      copy.textContent = 'Copied';
    }) }, 'Copy the link');
    show('share', h('h3', title), h('p.link', url),
      h('div.row',
        navigator.share ? h('button.big', { type: 'button', onclick: () => navigator.share({ text, url }).catch(() => {}) }, 'Share')
          : h('a.big', { href: `https://wa.me/?text=${encodeURIComponent(`${text} ${url}`)}`, target: '_blank', rel: 'noopener' }, 'Send on WhatsApp'),
        copy),
      h('p.hint', 'The link shows the group’s name and lets people ask to join. It doesn’t let anyone in.'));
  };
  const invite = () => shareSheet(`Join ${state.group.name} on Second Key:`, 'Invite people');

  const personSheet = (m) => {
    const canRemove = m.key !== seat.key && state.members.length - 1 >= state.group.keys;
    const button = h('button.quiet.danger', { type: 'button', onclick: act(null, async () => {
      const who = { id: newId(), name: m.name, key: m.key };
      await send('/remove', { request: who.id, target: m.key, sig: await seat.sign(words.askRemove(group(), who)) });
      close();
    }) }, `Ask to take ${m.name} out`);
    show(`person ${m.key}`, h('h3', m.name),
      h('p', m.letInBy.length ? `Let in by ${m.letInBy.join(' and ')}.` : 'Opened the group.', ' ', `Put in ${dollars(m.in)}, spent ${dollars(m.out)}.`),
      h('p.hint', 'Their key, which is also a Solana address:'), h('p.link', m.key),
      canRemove ? button : m.key === seat.key ? null : h('p.hint', `Taking ${m.name} out would leave fewer than ${state.group.keys} people.`));
  };

  // ---- the card ----

  const cardFace = () => {
    const { card, group: g } = state;
    const live = state.requests.find((r) => r.id === card?.onFor);
    const asked = live ?? state.requests.find((r) => r.kind === 'buy');
    const lock = card?.lock ?? 'none';
    const word = { none: 'No card yet', locked: 'Locked', locking: 'Locking', opening: 'Switching on', on: 'On' }[lock];
    const line =
      lock === 'none' ? 'The first money in makes one.'
      : lock === 'on' && live ? h('span', live.mine ? 'For you, ' : `For ${live.by}, `, h('b', { 'data-until': live.until }, timeLeft(live.until - now())), ' left')
      : lock === 'locked' ? `Vibed confirmed this ${when(card.confirmedAt, now())}`
      : lock === 'opening' ? 'Waiting for Vibed to confirm' : 'Still on until Vibed confirms';
    const holes = Array.from({ length: g.keys }, (_, i) => {
      const who = asked?.yes[i];
      return hole({
        colour: who ? colourOf(who.key) : null, turned: !!who,
        label: who ? `${who.name} turned a key` : 'Waiting for a key',
      });
    });
    return h(`div.card.${lock}`, { 'aria-label': `The group’s virtual card. ${word}.` },
      h('div.face',
        h('p.kind', 'Virtual card', card?.last4 && h('span', ` ·· ${card.last4}`)),
        h('p.word', word),
        h('p.line', line)),
      h('div.holes', holes),
      card && h('p.balance', dollars(card.cents)));
  };

  // ---- what's happening now ----

  const holdButton = (r, label) => {
    const HOLD = 700;
    let began = 0;
    let frame = 0;
    const button = h('button.big.hold', { type: 'button', 'data-id': `hold-${r.id}` }, h('span', label));
    const stop = () => {
      cancelAnimationFrame(frame);
      began = 0;
      button.style.setProperty('--turn', 0);
      button.classList.remove('holding');
      if (holding) {
        holding = false;
        if (stale) draw();
      }
    };
    const done = act(button, async () => answer(r, true));
    const step = (t) => {
      began ||= t;
      const turn = Math.min(1, (t - began) / HOLD);
      button.style.setProperty('--turn', turn);
      if (turn < 1) return void (frame = requestAnimationFrame(step));
      navigator.vibrate?.(30);
      stop();
      void done();
    };
    button.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      holding = true;
      button.classList.add('holding');
      frame = requestAnimationFrame(step);
    });
    for (const e of ['pointerup', 'pointerleave', 'pointercancel']) button.addEventListener(e, () => {
      if (began) complain('Keep holding until your key has turned.', false);
      stop();
    });
    button.addEventListener('contextmenu', (e) => e.preventDefault());
    // A keyboard or screen reader press has no pointer behind it, and is deliberate already.
    button.addEventListener('click', (e) => {
      if (e.detail === 0) void done(e);
    });
    return button;
  };

  const ticket = (r) => {
    const left = r.need - r.yes.length;
    const back = r.mine && (r.state === 'asking' || r.state === 'ready')
      ? h('button.quiet', { type: 'button', onclick: act(null, async () => send('/withdraw', { request: r.id, sig: await seat.sign(words.withdraw(group(), r.id)) })) }, 'Take it back')
      : null;
    const no = r.canAnswer && !r.saidNo ? h('button.quiet', { type: 'button', onclick: act(null, () => answer(r, false)) }, r.kind === 'let_in' ? 'Keep them out' : r.kind === 'remove' ? 'They stay' : 'Say no') : null;
    const count = r.kind === 'buy' && r.state === 'asking' ? h('p.count', left === 1 ? 'One more key needed' : `${left} more keys needed`) : null;

    if (r.kind === 'buy') {
      const lines = [h('p.what', r.what), h('p.where', `${r.where}, up to ${dollars(r.cents)}`)];
      if (r.state === 'on' && r.mine) return h('article.ticket.live', lines, secretsBox(r), declines(r), lockButton(r));
      if (r.state === 'on') return h('article.ticket.live', h('p.who', `${r.by} is buying`), lines, declines(r), lockButton(r));
      if (r.state === 'opening') return h('article.ticket', h('p.who', r.mine ? 'Your key fits' : `${r.by} is buying`), lines, h('p.count', 'Switching the card on…'));
      if (r.state === 'ready') {
        const busy = state.card.onFor !== null;
        return h('article.ticket', h('p.who', r.mine ? 'The group said yes' : `${r.by} has the group’s yes`), lines,
          r.mine ? [h('p.hint', busy ? 'Someone is using the card. You’re next.' : `Go to the checkout first. The card stays on for ${state.windowMinutes} minutes.`),
            h('button.big', { type: 'button', disabled: busy, 'data-id': `use-${r.id}`, onclick: act(null, () => send('/use', { request: r.id })) }, 'Switch the card on')] : null,
          back && h('div.row', back));
      }
      return h('article.ticket', h('p.who', r.mine ? 'You asked' : `${r.by} asks`), lines, count,
        r.canAnswer ? h('div.row', holdButton(r, 'Hold to turn your key'), no) : null,
        r.no.length ? h('p.hint', `${r.no.map((v) => v.name).join(', ')} said no.`) : null,
        r.mine ? h('div.row', inviteLink && h('button.big', { type: 'button', onclick: () => shareSheet(`I want to buy ${r.what} (up to ${dollars(r.cents)}). Turn your key:`, 'Tell the others') }, 'Tell the others'), back) : null);
    }
    const joining = r.kind === 'let_in';
    return h('article.ticket.joiner', h('p.who', joining ? 'At the door' : `${r.by} asks`), h('p.what', joining ? `${r.who.name} wants to join` : `Take ${r.who.name} out?`),
      h('p.where', joining
        ? (r.need > 1 ? `Letting someone in takes ${r.need} keys, like buying. ${left} to go.` : 'Only say yes if you’re sure it’s them.')
        : `${left} more ${left === 1 ? 'key' : 'keys'} needed.`),
      r.canAnswer ? h('div.row', holdButton(r, joining ? `Hold to let ${r.who.name} in` : 'Hold to agree'), no)
        : r.yes.some((v) => v.key === seat.key) ? h('p.count', 'You turned your key. Someone else has to turn the next one.') : null,
      back && h('div.row', back));
  };

  const declines = (r) => r.declines.map((d) => h('p.hint.bad', `${d.where} was turned down for ${dollars(d.cents)}${d.reason ? `: ${d.reason}` : ''}.`));

  const lockButton = (r) => h('button.quiet', { type: 'button', onclick: act(null, async () => send('/lock', { request: r.id, sig: await seat.sign(words.lock(group(), r.id)) })) }, r.mine ? 'I’m done, lock it' : 'Lock it now');

  const secretsBox = (r) => {
    if (!secrets) return h('p.count', 'Getting the card number…');
    if (secrets.detailsUrl) return h('p', h('a.big', { href: secrets.detailsUrl, target: '_blank', rel: 'noopener noreferrer' }, 'Open the card details'));
    const part = (label, value, shown = value) => value && h('div.secret', h('dt', label), h('dd', shown), h('button.quiet', {
      type: 'button', 'aria-label': `Copy ${label.toLowerCase()}`, onclick: act(null, async (e) => {
        const b = e.currentTarget;
        await navigator.clipboard.writeText(value);
        b.textContent = 'Copied';
      }),
    }, 'Copy'));
    return [
      h('dl.secrets', part('Card number', secrets.number, secrets.number.replace(/(\d{4})(?=\d)/g, '$1 ')), part('Expires', secrets.expiry), part('Security code', secrets.cvv),
        part('Name', secrets.name), part('Billing address', secrets.billingAddress)),
      secrets.codes.length ? h('p.code', 'The shop’s code: ', h('b', secrets.codes.at(-1).code)) : null,
      h('p.hint', `It can be charged up to the full ${dollars(state.card.cents)} while it’s on, so it locks after the first purchase.`),
    ];
  };

  /** Fetches the number once the card is on for me, then watches for a shop's code. */
  const wantSecrets = async (r) => {
    if (secretsFor === r.id) return;
    secretsFor = r.id;
    while (secretsFor === r.id && state?.card?.onFor === r.id) {
      try {
        const next = await call('GET', `${base}/card`, { token: seat.token });
        if (secretsFor !== r.id) return;
        // A single-use link mustn't be swapped while someone is about to press it.
        const changed = !secrets || (!next.detailsUrl && JSON.stringify(next) !== JSON.stringify(secrets));
        if (changed) {
          secrets = next;
          draw();
        }
      } catch (error) {
        if (error.status === 403) return;
      }
      await new Promise((go) => setTimeout(go, 5000));
    }
  };

  /** Deliver a seal the server has signed. Whoever's page is quickest does it, and if it fails the next lock gets another go. */
  const seal = async () => {
    const todo = state.toSeal;
    if (!todo || sealing >= todo.n) return;
    sealing = todo.n;
    await new Promise((go) => setTimeout(go, Math.random() * 2500));
    if (state.toSeal?.n !== todo.n) return;
    const post = (path) => (body) => call('POST', base + path, { token: seat.token, body });
    await deliverSeal(todo, post('/seal'), post('/sealed')).catch(() => {});
  };

  /** The payment as a square code, drawn once and kept, so it doesn't blink while someone scans it. */
  const payCode = (p) => {
    const kept = codes.get(p.id);
    if (kept) return kept;
    const box = h('div.qr');
    codes.set(p.id, box);
    call('GET', `${base}/money/${p.id}/qr`, { token: seat.token }).then(({ size, dark }) => {
      const path = dark.map(([x, y]) => `M${x + 2} ${y + 2}h1v1h-1z`).join('');
      box.replaceChildren(svg('svg', { viewBox: `0 0 ${size + 4} ${size + 4}`, role: 'img', 'aria-label': 'Payment code for a Solana wallet' },
        svg('rect', { width: size + 4, height: size + 4, fill: '#fff' }), svg('path', { d: path, fill: '#17203a' })));
    }).catch(() => codes.delete(p.id));
    return box;
  };

  const payment = (p) => {
    if (p.state === 'paid') return h('article.ticket', h('p.who', `${p.mine ? 'Your' : `${p.by}’s`} money is in`), h('p.what', dollars(p.cents)), h('p.count', p.purpose === 'card' ? 'Vibed is making the card…' : 'Vibed is loading the card…'));
    const test = state.mode !== 'live';
    const qr = test ? null : payCode(p);
    const drop = h('button.quiet', { type: 'button', onclick: act(null, () => send(`/money/${p.id}/drop`, {})) }, 'Drop it');
    const vibedPage = /^https:\/\/vibed\.cards\//.test(p.checkoutUrl) ? p.checkoutUrl : null;
    return h('article.ticket', h('p.who', p.mine ? 'You’re putting in' : `${p.by} is putting in`), h('p.what', dollars(p.cents)),
      h('p.where', `Pay exactly ${(p.payCents / 100).toFixed(2)} USDC on Solana, fees included.`),
      test
        ? [h('button.big', { type: 'button', 'data-id': `pay-${p.id}`, onclick: act(null, () => send(`/money/${p.id}/pretend`, {})) }, 'Pretend to pay'),
          h('p.hint', 'This is test money. Don’t send real USDC here.')]
        : [qr, h('p.link', p.address), h('div.row', h('a.big', { href: p.solanaUrl }, 'Open my wallet'), vibedPage && h('a.quiet', { href: vibedPage, target: '_blank', rel: 'noopener' }, 'Vibed’s payment page')),
          h('p.hint', 'Send USDC only, on Solana only. Anything else is lost.')],
      h('div.row', drop));
  };

  const nextStep = () => {
    const { card, members, group: g } = state;
    const alone = members.length < g.keys;
    const paying = state.payments.length > 0;
    if (alone && state.requests.some((r) => r.kind === 'let_in')) return null;
    if (alone && inviteLink) {
      const more = g.keys - members.length;
      return h('article.ticket.hello', h('p.what', `Invite ${more === 1 ? 'someone' : `${more} people`}`), h('p.where', `This card needs ${g.keys} keys, and there ${members.length === 1 ? 'is only yours' : `are ${members.length}`}.`),
        h('div.row', h('button.big', { type: 'button', onclick: invite }, 'Send the link')));
    }
    if (!card && !paying) {
      return h('article.ticket.hello', h('p.what', 'Put the first money in'), h('p.where', 'That makes the group’s virtual card. It’s locked from the start.'),
        h('div.row', h('button.big', { type: 'button', onclick: act(null, moneySheet) }, 'Put money in')));
    }
    return null;
  };

  // ---- the rack and the book ----

  const rack = () => {
    const asked = state.requests.find((r) => r.kind === 'buy');
    return h('section.rack', h('h2', 'Keys'), h('ul',
      state.members.map((m, i) => {
        const inLock = asked?.yes.some((v) => v.key === m.key);
        return h(`li${inLock ? '.gone' : ''}`, h('button', { type: 'button', 'aria-label': `${m.name}${m.key === seat.key ? ', you' : ''}`, onclick: () => personSheet(m) },
          h('i.hook'), keySvg(m.key), fob(m.key === seat.key ? 'You' : m.name, i)));
      }),
      inviteLink && h('li.empty', h('button', { type: 'button', onclick: invite, 'aria-label': 'Invite someone' }, h('i.hook'), h('span.plus', '+'), h('span', 'Invite')))));
  };

  const book = () => {
    const lines = [...state.book].reverse();
    const shown = lines.slice(0, root.dataset.lines ? Number(root.dataset.lines) : 12);
    const result = h('p.hint', { role: 'status' });
    const check = h('button.quiet', { type: 'button', onclick: act(null, async () => {
      result.className = 'hint';
      result.textContent = 'Checking every line in this browser…';
      const r = await checkBook(await call('GET', `${base}/book`, { token: seat.token }), seat.key);
      result.classList.toggle('bad', !r.ok);
      result.textContent = !r.ok ? r.why
        : `${r.lines} lines, one unbroken chain. ${r.signatures} signatures fit, ${r.mine} of them yours.${r.seal ? (r.seal.checked ? ` Line ${r.seal.n} matches its seal on Solana.` : ` Solana didn’t answer about the seal on line ${r.seal.n}.`) : ''}`;
    }) }, 'Check the book');
    const seal = state.sealed;
    return h('section.book', h('h2', 'The book'),
      state.stopped ? h('p.stopped', h('b', state.stopped), state.stopped === 1 ? ' charge stopped by the lock' : ' charges stopped by the lock') : null,
      h('ol', shown.map((l) => h(`li${MOOD[l.kind] ? `.${MOOD[l.kind]}` : ''}`, h('span', tell(l)), h('small', when(l.at, now()), l.signed ? ', signed' : '')))),
      h('div.row', check, seal && h('a.quiet', { href: `https://explorer.solana.com/tx/${encodeURIComponent(seal.tx)}${seal.cluster === 'mainnet-beta' ? '' : `?cluster=${encodeURIComponent(seal.cluster)}`}`, target: '_blank', rel: 'noopener' }, `Seal on Solana, line ${seal.n}`)),
      result);
  };

  // ---- drawing ----

  const now = () => Date.now() + skew;

  function draw() {
    if (!state?.members) return;
    if (holding) return void (stale = true);
    stale = false;
    const focus = root.contains(document.activeElement) ? document.activeElement.dataset?.id : null;
    const { card, requests, payments } = state;
    const mineOn = requests.find((r) => r.state === 'on' && r.mine);
    // The number matters now, so the link that got us here makes room for it.
    if (mineOn && sheet === 'share') {
      sheet = null;
      sheetBox.hidden = true;
      sheetBox.replaceChildren();
    }
    if (mineOn) void wantSecrets(mineOn);
    else {
      secrets = null;
      secretsFor = null;
    }
    root.dataset.lock = card?.lock ?? 'none';
    void seal();
    top.replaceChildren(...[
      h('header', h('h1', state.group.name), h('span.pill', state.mode === 'live' ? 'Real money' : 'Test money')),
      offline ? h('p.warn', 'You’re offline. This may be out of date.') : null,
!offline && state.trouble ? h('p.warn', trouble()) : null,
      cardFace(),
    ].filter(Boolean));
    const order = { on: 0, opening: 1, ready: 2, asking: 3 };
    const tickets = [...requests].sort((a, b) => order[a.state] - order[b.state] || a.at - b.at);
    const ended = !tickets.length && !payments.length && state.recent[0]?.kind === 'buy' && now() - state.recent[0].at < 15 * 60_000 ? outcome(state.recent[0]) : null;
    const canAsk = card && state.members.length >= state.group.keys && !requests.some((r) => r.kind === 'buy' && r.mine);
    main.replaceChildren(...[
      ended, ...tickets.map(ticket), ...payments.map(payment), nextStep(),
      card && h('div.row.acts',
        canAsk && h('button.big', { type: 'button', 'data-id': 'ask', onclick: askSheet }, 'Ask to buy something'),
        h('button.quiet', { type: 'button', 'data-id': 'money', onclick: act(null, moneySheet) }, 'Put money in')),
    ].filter(Boolean));
    side.replaceChildren(rack(), book());
    if (focus) root.querySelector(`[data-id="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
  }

  const trouble = () => {
    if (state.trouble === 'CARD_NOT_FOUND') return `Vibed doesn’t have this card any more.${state.mode === 'live' ? ' Tell whoever runs this site.' : ' Its sandbox may have been reset, so open a new group.'}`;
    return state.card && state.card.lock !== 'locked' ? 'Vibed isn’t answering, so the card may still be on. We keep trying to lock it.' : 'Vibed isn’t answering right now. We keep trying.';
  };

  const outcome = (r) => {
    const spent = r.charges.reduce((sum, c) => sum + c.cents, 0);
    const text = { bought: `${r.mine ? 'You' : r.by} paid ${dollars(spent)}`, nothing: 'Nothing was bought', refused: 'The group said no', withdrawn: 'Request taken back', expired: 'Nobody answered in time' }[r.result];
    return h(`article.ticket.ended.${r.result}`, h('p.what', text), h('p.where', r.result === 'bought' ? `${r.what}, from ${r.where}. The group had agreed up to ${dollars(r.cents)}.` : r.what));
  };

  const title = document.title;
  const clock = setInterval(() => {
    for (const el of root.querySelectorAll('[data-until]')) el.textContent = timeLeft(Number(el.dataset.until) - now());
  }, 500);

  const unfollow = follow(groupId, seat.token, (next, off) => {
    offline = off;
    if (!next) return onGone();
    if (next.now) skew = next.now - Date.now();
    state = next;
    draw();
    const forMe = next.requests?.filter((r) => r.canAnswer && !r.saidNo).length ?? 0;
    if (inviteLink) document.title = forMe ? `(${forMe}) ${next.group.name} needs your key` : next.group ? `${next.group.name} | Second Key` : title;
    onState(next);
  });

  return {
    act: (work) => act(null, work)(),
    say: complain,
    stop() {
      clearInterval(clock);
      unfollow();
      secretsFor = null;
    },
  };
}

export { COLOURS };
