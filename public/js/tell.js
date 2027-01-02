import { dollars } from '../shared/words.js';

// One plain sentence for each kind of line in the book.

const and = (names) => (names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

const TELL = {
  opened: (d) => `${d.by} opened the group. The card needs ${d.keys} keys.`,
  knocked: (d) => `${d.name} asked to join.`,
  let_in_yes: (d) => `${d.voter} said yes to letting ${d.name} in.`,
  let_in_no: (d) => `${d.voter} said no to letting ${d.name} in.`,
  let_in: (d) => `${d.name} is in, let in by ${and(d.by)}.`,
  let_in_refused: (d) => `The group kept ${d.name} out.`,
  asked_remove: (d) => `${d.by} asked to take ${d.name} out.`,
  remove_yes: (d) => `${d.voter} agreed to take ${d.name} out.`,
  remove_no: (d) => `${d.voter} wants ${d.name} to stay.`,
  removed: (d) => `${d.name} is out of the group.`,
  remove_refused: (d) => `${d.name} stays.`,
  asked: (d) => `${d.by} turned the first key: ${d.what} at ${d.where}, up to ${dollars(d.cents)}.`,
  buy_yes: (d) => `${d.voter} turned a key for ${d.by}: ${d.what}.`,
  buy_no: (d) => `${d.voter} said no to ${d.what}.`,
  buy_refused: (d) => `The group said no to ${d.what}.`,
  withdrawn: (d) => `${d.by} took back a request${d.what ? `: ${d.what}` : ''}.`,
  on: (d) => `Vibed switched the card on for ${d.by}, for ${d.minutes} minutes.`,
  lock_asked: (d) => `${d.by} locked the card early.`,
  locked: (d) => (d.first ? 'Vibed locked the new card.' : 'Vibed locked the card again.'),
  time_up: (d) => `Time ran out. ${d.by} didn’t buy ${d.what}.`,
  lapsed: (d) => (d.what ? `Nobody answered in time about ${d.what}.` : `Nobody answered in time about ${d.name}.`),
  declined: (d) => `${d.where} was turned down: ${dollars(d.cents)}.`,
  stopped: (d) => `The lock stopped ${d.where} from taking ${dollars(d.cents)}.`,
  refund: (d) => `${d.where} paid back ${dollars(d.cents)}.`,
  surprise: (d) => `${d.where} took ${dollars(d.cents)} while the card was locked. Nobody agreed to this.`,
  spent: (d) => `${d.by} paid ${d.where} ${dollars(d.cents)} for ${d.what}${d.over ? `. That’s ${dollars(d.over)} more than agreed.` : '.'}`,
  money_in: (d) => `${d.by} put in ${dollars(d.cents)}, and paid ${dollars(d.paid)} with fees.`,
  money_stuck: (d) => (d.why === 'underpaid' ? `${d.by}’s payment was too small, so it didn’t reach the card.` : `${d.by}’s payment arrived but the card wasn’t loaded.`),
  card_made: (d) => `Vibed made the group’s virtual card with ${d.by}’s payment.`,
  card_reused: () => 'Vibed’s sandbox has no room for new test cards, so this group got an old practice group’s card, emptied first.',
  card_lent: () => 'This practice group was left alone, so its test card went to another group. Put money in to get a new one.',
  second_card: (d) => `An old payment link was paid, so a second card holds ${d.by}’s ${dollars(d.cents)}. It’s locked. Tell whoever runs this site.`,
  found_open: () => 'The card was switched on from outside this app, so it’s being locked again.',
};

/** Lines that should stand out, because money moved or something was stopped. */
export const MOOD = {
  spent: 'spent', money_in: 'in', refund: 'in', stopped: 'good', let_in: 'good', surprise: 'bad', found_open: 'bad', second_card: 'bad', money_stuck: 'bad',
};

export const tell = (line) => (TELL[line.kind] ?? (() => line.kind))(line.data);
