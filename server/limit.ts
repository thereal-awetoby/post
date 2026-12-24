// Every email costs us network fees, so there are only so many in an hour.

const HOUR = 3_600_000;

export class Limit {
  readonly #each: number;
  readonly #all: number;
  #recent: { who: string; time: number }[] = [];

  constructor(each: number, all: number) {
    this.#each = each;
    this.#all = all;
  }

  /** Counts one more for `who`, or refuses. */
  count(who: string) {
    const now = Date.now();
    this.#recent = this.#recent.filter(({ time }) => now - time < HOUR);
    const own = this.#recent.filter((earlier) => earlier.who === who).length;
    if (own >= this.#each || this.#recent.length >= this.#all) {
      throw new Refusal("That's a lot of email for one hour. Please try again later.");
    }
    this.#recent.push({ who, time: now });
  }
}

/** Something the visitor can fix. The message is shown to them. */
export class Refusal extends Error {}
