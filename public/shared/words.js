// The exact words a person signs when they turn their key.
//
// The browser builds these words, shows what they mean and signs them. The
// server builds the same words again from what it knows and checks the
// signature against them, so nobody can sign one thing and be recorded as
// having said another. Both sides import this one file.

/** @typedef {{ id: string, name: string }} GroupRef */
/**
 * @typedef {object} BuyRef
 * @property {string} id
 * @property {string} what
 * @property {string} where
 * @property {number} cents
 * @property {string} byName
 */

/** Dollars with two decimals, from whole cents. */
export function dollars(/** @type {number} */ cents) {
  const sign = cents < 0 ? '-' : '';
  const n = Math.abs(Math.round(cents));
  const whole = String(Math.floor(n / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}$${whole}.${String(n % 100).padStart(2, '0')}`;
}

/** One line of plain text: no control characters, no doubled spaces. */
export function clean(/** @type {unknown} */ text, /** @type {number} */ max) {
  return String(text ?? '')
    .normalize('NFKC')
    // Control, zero-width and text-direction characters could make the words
    // on screen differ from the words that are signed.
    .replace(/\p{Cf}/gu, '')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim();
}

const lines = (/** @type {string[]} */ ...parts) => ['Second Key', ...parts].join('\n');

export const words = {
  /** @param {GroupRef} group @param {string} name @param {number} keys */
  open: (group, name, keys) =>
    lines(`I am ${name} and I open this group.`, `Name: ${group.name}`, `Keys needed: ${keys}`, `Group: ${group.id}`),

  /** @param {GroupRef} group @param {string} name @param {string} request */
  join: (group, name, request) =>
    lines(`I am ${name} and I ask to join.`, `Group: ${group.id}`, `Request: ${request}`),

  /** @param {GroupRef} group @param {BuyRef} buy */
  ask: (group, buy) =>
    lines(
      'I turn the first key.',
      `Buy: ${buy.what}`,
      `At: ${buy.where}`,
      `Up to: ${dollars(buy.cents)}`,
      `Asked by: ${buy.byName}`,
      `Group: ${group.id}`,
      `Request: ${buy.id}`,
    ),

  /** @param {GroupRef} group @param {BuyRef} buy @param {boolean} yes */
  answerBuy: (group, buy, yes) =>
    lines(
      yes ? 'Yes. I turn my key.' : 'No. I keep my key.',
      `Buy: ${buy.what}`,
      `At: ${buy.where}`,
      `Up to: ${dollars(buy.cents)}`,
      `Asked by: ${buy.byName}`,
      `Group: ${group.id}`,
      `Request: ${buy.id}`,
    ),

  /** @param {GroupRef} group @param {{id: string, name: string, key: string}} who @param {boolean} yes */
  answerJoin: (group, who, yes) =>
    lines(
      yes ? 'Yes. Let them in.' : 'No. Keep them out.',
      `Name: ${who.name}`,
      `Their key: ${who.key}`,
      `Group: ${group.id}`,
      `Request: ${who.id}`,
    ),

  /** @param {GroupRef} group @param {{id: string, name: string, key: string}} who */
  askRemove: (group, who) =>
    lines('I ask to take someone out.', `Name: ${who.name}`, `Their key: ${who.key}`, `Group: ${group.id}`, `Request: ${who.id}`),

  /** @param {GroupRef} group @param {{id: string, name: string, key: string}} who @param {boolean} yes */
  answerRemove: (group, who, yes) =>
    lines(
      yes ? 'Yes. Take them out.' : 'No. They stay.',
      `Name: ${who.name}`,
      `Their key: ${who.key}`,
      `Group: ${group.id}`,
      `Request: ${who.id}`,
    ),

  /** @param {GroupRef} group @param {string} request */
  withdraw: (group, request) => lines('I take my request back.', `Group: ${group.id}`, `Request: ${request}`),

  /** @param {GroupRef} group @param {string} request */
  lock: (group, request) => lines('Lock the card now.', `Group: ${group.id}`, `Request: ${request}`),
};
