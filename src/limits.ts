/** A fixed number of tries per person in a rolling window, kept in memory. */
export class Limit {
  #max: number;
  #ms: number;
  #hits = new Map<string, number[]>();
  constructor(max: number, ms: number) {
    this.#max = max;
    this.#ms = ms;
  }
  /** Counts a try. False when there have been too many. */
  allow(who: string, now: number): boolean {
    const recent = (this.#hits.get(who) ?? []).filter((t) => now - t < this.#ms);
    if (recent.length >= this.#max) return false;
    recent.push(now);
    this.#hits.set(who, recent);
    if (this.#hits.size > 5000) this.#sweep(now);
    return true;
  }
  #sweep(now: number) {
    for (const [who, hits] of this.#hits) if (hits.every((t) => now - t >= this.#ms)) this.#hits.delete(who);
  }
}
