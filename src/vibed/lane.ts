/**
 * One call to Vibed at a time, the most urgent first.
 *
 * Vibed's sandbox can answer "done" and then not have it, most often for calls
 * that overlap and for the first one after a pause (measured on 31 December
 * 2026: six payments made together, two kept). What has been read back once
 * stays: 21 of 21. So in the sandbox each step holds this queue until it has
 * been read back, and is done again if it's gone. A lock goes to the front.
 */
export class Lane {
  #busy = false;
  #waiting: { rank: number; go: () => void }[] = [];
  #patience: number;

  /** `patience`: how long a lock waits for a call that hangs before it goes anyway. */
  constructor(patience = 10_000) {
    this.#patience = patience;
  }

  async run<T>(rank: Rank, work: () => Promise<T>): Promise<T> {
    const mine = await this.#turn(rank);
    try {
      return await work();
    } finally {
      if (mine) this.#next();
    }
  }

  /** Resolves true when it's our turn, false when a lock stopped waiting for one. */
  #turn(rank: Rank): Promise<boolean> {
    if (!this.#busy) {
      this.#busy = true;
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const entry = { rank, go: () => (clearTimeout(timer), resolve(true)) };
      const at = this.#waiting.findIndex((w) => w.rank > rank);
      if (at < 0) this.#waiting.push(entry);
      else this.#waiting.splice(at, 0, entry);
      if (rank === LOCK) {
        timer = setTimeout(() => {
          this.#waiting = this.#waiting.filter((w) => w !== entry);
          resolve(false);
        }, this.#patience);
      }
    });
  }

  #next() {
    const next = this.#waiting.shift();
    if (next) next.go();
    else this.#busy = false;
  }
}

export type Rank = 0 | 1 | 2;
/** Locking a card, and reading it back. */
export const LOCK = 0;
/** Someone is waiting on their page for this. */
export const PERSON = 1;
/** Just looking. */
export const LOOK = 2;
