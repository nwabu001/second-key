# Second Key

**The group card that needs a second key.** Share one virtual card with your team, your club or your house. It stays frozen until someone else says yes.

- **Live:** https://secondkey.pages.dev
- **Try both sides in a minute:** https://secondkey.pages.dev/try (no sign-up, no wallet, test money)
- Built for the Vibed Hackathon on Vibed's white-label Cards API and Solana. MIT licence.

![Second Key](public/share.png)

## What it does

1. Ada wants to buy something. They write what, where and up to how much, and turn the first key.
2. Bola gets the link and turns the second key. The card unfreezes for Ada, for ten minutes. Only Ada sees the number.
3. Ada pays. The card freezes again and the purchase goes into a book the whole group can read and check.

At any other time the card is frozen, so a trial that renews or a number that leaked gets turned down. The book shows which shop tried and for how much.

Letting someone into the group takes the same number of keys as buying. Otherwise one person could let in their own second phone and say yes to themselves.

## What's real and what isn't

| Part | State |
|---|---|
| Groups, keys, signatures, the book | Real |
| Cards, freezing, balances, activity, webhooks | Vibed's API with a `vbd_test_` key: Vibed's sandbox, test money |
| Without a key | A built-in copy of the sandbox, written from Vibed's public reference. The site says so at the top of every page |
| Payments in USDC | Vibed's API makes each one. Its sandbox gives no wallet link, so with test money a "Pretend to pay" button pays it |
| The shop | A pretend one. It reads the card's real frozen state from the API and pays or declines |
| Seals on Solana | Real memo transactions on Solana's test network, when a seal key is set |
| Real money | The code path exists, is switched off, and hasn't been run |

## How it uses Vibed

| Moment | Call |
|---|---|
| Show prices before anything else | `GET /pricing` |
| First money in makes the card | `POST /payments` with `type: card`, `card_type: online` |
| More money in | `POST /payments` with `type: topup` |
| Watch a payment land | `GET /payments/{id}`, `payment.*` webhooks |
| The lock | `POST /cards/{id}/freeze`, `POST /cards/{id}/unfreeze`, then `GET /cards/{id}` to prove it |
| The buyer's ten minutes | `GET /cards/{id}?reveal=true`, `GET /cards/{id}/codes` |
| What was bought or stopped | `GET /cards/{id}/transactions`, `card.transaction` webhook |
| Test money | `POST /sandbox/payments/{id}/pay`, `POST /sandbox/cards/{id}/transactions` |

It asks for Vibed's **online** cards on purpose. Standard cards need one person's phone number, and Vibed fills in the other cardholder details. That isn't right for a card that belongs to a group.

## How it uses Solana

- **Every member's key is a Solana key.** It's made in the browser with WebCrypto and can't be read back out where the browser allows that. Nobody installs a wallet.
- **Every yes is signed** in Solana's off-chain message format, version 1. The words include the item, the shop, the amount and the group, so a signature can't be reused for anything else.
- **The group pays in** with USDC on Solana, to an address Vibed makes for each payment. With test money a button stands in for it.
- **The book can be sealed on chain.** Each line's hash covers the line before it. When the card locks, that line's hash goes into a memo on Solana's test network. The server signs it and a member's browser delivers it, because free Solana servers turn shared hosts away. A browser can't change it: only the server's own signature is accepted. "Check the book" redoes every hash and signature in your browser and compares the seal with what Solana holds.

## How it stays honest about the lock

```mermaid
sequenceDiagram
  participant A as Ada's phone
  participant S as Second Key
  participant V as Vibed
  participant B as Bola's phone
  A->>S: ask, signed
  B->>S: yes, signed
  S->>V: unfreeze
  V-->>S: frozen: false
  S-->>A: on for 10:00, card number
  A->>V: pays at a shop
  V-->>S: card.transaction
  S->>V: freeze
  V-->>S: frozen: true
  S-->>A: locked
  S-->>B: locked, $20.00 at claude.ai
```

- The rules (`src/group.ts`) say what should be true. The keeper (`src/keeper.ts`) makes it true at Vibed and keeps trying. The page says "Locked" only after Vibed's own answer says the card is frozen.
- Calls for one group run one after another, so an unfreeze can't overtake a freeze.
- The app runs in one Cloudflare Durable Object. Before a card is switched on, an alarm is saved that will wake the app to lock it, even if nobody has the page open and the server has restarted. A second object checks on it every minute while anything is unfinished.
- If the server dies while a card is on, it locks the card when it comes back. If it dies halfway through switching one on, it locks the card first and the yes still counts.
- The host is free and has daily limits. Past 70% of them no card is switched on, because nothing could run to lock it.
- A webhook is only a nudge. What happened is always read from the API, so a repeated or forged event can't add a line.

## What the real sandbox taught us

- **It keeps an account's test data in one piece, so calls that overlap undo each other.** Six payments made together: two were kept. All calls now go through one queue (`src/vibed/lane.ts`), with locks at the front.
- **Locks are proven on the live site, not only in tests.** A card was left on for ten minutes with no page open, and the server was replaced halfway through. Time ran out at 600.0 s and Vibed confirmed the lock at 602.2 s. `qa/restart.sh` repeats it.
- **A crash halfway through switching a card on used to give the buyer a fresh ten minutes.** Our own kill test found it. Now the card is locked first, and the yes still counts.
- **It holds 50 cards and can't close one.** When it's full, a new group gets the card of a practice group that was left alone for 15 minutes, emptied first. Both books say so. Cards of real groups are never reused.

## Limits you should know

- Vibed has no limit per purchase. While the card is on it can be charged up to its whole balance. That's why it locks after the first purchase, why the window is short, and why anyone in the group can lock it early.
- Money on the card can be spent, not sent back. The API has no call for that.
- If you lose the browser that holds your key, you join again with a new one and the group lets you in.
- The person who runs the server holds the Vibed account. The book shows what they did, and it can't stop them.

## Run it

Needs Node 22.18 or newer. There is no build step.

```sh
npm ci
npm run check   # types and 73 tests
npm run dev     # http://localhost:8080, on the built-in copy of the sandbox
```

To use Vibed's real sandbox, copy `.env.example` to `.env`, put in your `vbd_test_` key, and run `npm run preflight`. It walks one test card through its whole life and says what fits.

## Where things are

| Path | What |
|---|---|
| `src/group.ts` | Every rule, with no network or clock in it |
| `src/keeper.ts` | Makes the real card match the rules |
| `src/vibed/client.ts` | Vibed's API: retries, idempotency keys, one place that knows its shapes |
| `src/vibed/standin.ts` | The copy of the sandbox, for tests and for running without a key |
| `worker/` | The Cloudflare side: the object that runs the app, its watchdog, and the small Worker that Pages puts in front |
| `test/cloud.ts` | Kills the app on Cloudflare's own runtime while a card is on, and times the lock |
| `src/store.ts` | SQLite. A change and its lines in the book are saved together or not at all |
| `src/seal.ts` | The memo on Solana, built by hand and checked in tests against Solana's own library |
| `public/shared/` | The words people sign and the chain. The browser and the server import the same files |
| `public/js/panel.js` | One person's view of a group |
| `test/fuzz.test.ts` | Five people pressing things at random while Vibed fails at random. The card is never on without enough keys |

Second Key is an independent project. It isn't run by Vibed.
