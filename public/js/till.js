import { dollars } from '../shared/words.js';
import { call } from './api.js';
import { h, toCents } from './dom.js';

/**
 * A pretend shop, for test money only. It asks Vibed whether the card is
 * frozen and takes the payment or turns it down, the way a real shop's bank
 * would. Anyone can press it at any time, which is the point: a locked card
 * says no.
 */
export function mountTill(root, { groupId, token }) {
  const shop = h('input', { id: `shop-${groupId}`, maxlength: 40, value: 'claude.ai', autocomplete: 'off' });
  const amount = h('input', { id: `amount-${groupId}`, inputmode: 'decimal', value: '20.00', autocomplete: 'off' });
  const slip = h('p.slip', { role: 'status', 'aria-live': 'polite' }, 'Ready');
  const button = h('button.big', { type: 'submit' }, 'Pay with the card');
  let touched = false;
  for (const input of [shop, amount]) input.addEventListener('input', () => (touched = true));
  const till = h('form.till', {
    onsubmit: async (event) => {
      event.preventDefault();
      if (button.getAttribute('aria-busy') === 'true') return;
      const cents = toCents(amount.value);
      if (cents === null) return void (slip.textContent = 'Write an amount, like 20.00');
      button.setAttribute('aria-busy', 'true');
      till.dataset.said = '';
      slip.textContent = 'Asking the bank…';
      try {
        const { approved } = await call('POST', `/api/groups/${groupId}/shop`, { token: token(), body: { where: shop.value, cents } });
        till.dataset.said = approved ? 'yes' : 'no';
        slip.textContent = approved ? `Approved, ${dollars(cents)}` : 'Declined';
      } catch (error) {
        slip.textContent = error.message;
      } finally {
        button.removeAttribute('aria-busy');
      }
    },
  }, h('h2', 'Pretend shop'), slip,
  h('div.two', h('div.field', h('label', { for: shop.id }, 'Shop'), shop), h('div.field', h('label', { for: amount.id }, 'Amount'), amount)), button,
  h('p.hint', `Test money only. It checks the card’s real state at ${document.body.dataset.mode === 'copy' ? 'the copy of Vibed’s sandbox' : 'Vibed’s sandbox'}, so a locked card is turned down.`));
  root.replaceChildren(till);
  till.hidden = true;
  return {
    see(state) {
      till.hidden = !state.card;
      // Fill in what the group just agreed to, unless someone is typing here.
      const on = state.requests.find((r) => r.id === state.card?.onFor);
      if (on && !touched) {
        shop.value = on.where;
        amount.value = (on.cents / 100).toFixed(2);
      }
    },
  };
}
