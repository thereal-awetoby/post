// Moves lending rounds along: closes them, pays people, and runs the test
// borrower. Everything here is open to anyone; this only makes sure it happens.

import { xdr } from "@stellar/stellar-sdk";
import { type Deployment, USD } from "./deploy.ts";
import * as say from "./messages.ts";
import { address, i128, Refused, type Stellar, symbol, u32, u32s, u64 } from "./stellar.ts";
import type { Store } from "./store.ts";

interface Lend {
  who: string;
  amount: bigint;
  min_rate: number;
  filled: bigint;
  paid: bigint;
}

interface Borrow {
  who: string;
  amount: bigint;
  max_rate: number;
  filled: bigint;
  stage: number;
}

interface Book {
  lends: Lend[];
  borrows: Borrow[];
  /** Zero until the round has been closed. */
  due: bigint;
  rate: number;
  volume: bigint;
  owed: bigint;
  repaid: bigint;
}

interface Round {
  days: number;
  round: number;
  book: Book | null;
}

/** One side's offer in the open round. */
export interface Bid {
  who: string;
  amount: bigint;
  /** Hundredths of a percent a year. The least a lender takes, or the most a borrower pays. */
  rate: number;
}

/** Money on offer, or lent out once there is a loan. */
export interface Position {
  days: number;
  amount: bigint;
  /** The least the lender takes, or what the loan earns. */
  rate: number;
  /** The round is over, but the loan hasn't started yet. */
  closing: boolean;
  loan?: { back: bigint; due: number };
}

const TERMS = [30, 90];
const OFFERED = 0;
const RUNNING = 1;
const HOUSE_AMOUNT = 500n * USD;
const PAID_AT_ONCE = 10;
/** Stellar's servers take 200 questions at once. */
const RESUMED = 150;

export class Rounds {
  readonly #stellar: Stellar;
  readonly #deployment: Deployment;
  readonly #store: Store;
  /** The test borrower. */
  readonly #house: string;
  /** Rounds that still have something to do. */
  #watched: Round[] = [];
  #latest?: number;
  #lastRates: ({ rate: number } | null)[] = [];

  /** `stellar` has to use the test borrower's key. */
  constructor(stellar: Stellar, deployment: Deployment, store: Store) {
    this.#stellar = stellar;
    this.#deployment = deployment;
    this.#store = store;
    this.#house = stellar.payer.publicKey();
  }

  /** The open round, as of the last look at the ledger, and the rate it would close at now. */
  overview() {
    const now = this.#latest ?? 0;
    const terms = TERMS.map((days, index) => {
      const book = this.#watched.find((item) => item.round === now && item.days === days)?.book;
      const bid = (rate: number, { who, amount }: Lend | Borrow): Bid => ({ who, amount, rate });
      const lends = (book?.lends ?? []).map((lend) => bid(lend.min_rate, lend));
      const borrows = (book?.borrows ?? []).map((borrow) => bid(borrow.max_rate, borrow));
      const lastRate = this.#lastRates[index]?.rate ?? null;
      return { days, lends, borrows, rate: closingRate(lends, borrows), lastRate };
    });
    return { closesAt: (now + 1) * this.#deployment.roundSeconds, house: this.#house, terms };
  }

  /** Seconds until a round closes. */
  closesIn(round: number | bigint): number {
    const { roundSeconds } = this.#deployment;
    return (Number(round) + 1) * roundSeconds - Date.now() / 1000;
  }

  /** What an account has on offer and lent out, as of the last look at the ledger. */
  positions(account: string): Position[] {
    return this.#watched.flatMap(({ days, round, book }) =>
      (book?.lends ?? [])
        .filter(({ who }) => who === account)
        .flatMap(({ amount, filled, min_rate }): Position[] => {
          const { due, rate, repaid, owed } = book!;
          const closing = round !== this.#latest;
          if (due === 0n) return [{ days, amount, rate: min_rate, closing }];
          if (filled === 0n || repaid === owed) return [];
          const loan = { back: withInterest(filled, rate, days), due: Number(due) };
          return [{ days, amount: filled, rate, closing: false, loan }];
        }),
    );
  }

  /** Does whatever is due. Returns the emails to send about it. */
  async tick(): Promise<say.Message[]> {
    await this.refresh();
    const messages: say.Message[] = [];
    for (const item of this.#watched) {
      if (!item.book) continue;
      if (item.round === this.#latest) {
        await this.#borrow(item, item.book);
        continue;
      }
      if (item.book.due === 0n) {
        await this.#call("close", where(item));
        item.book = await this.#read(item);
      }
      const { book } = item;
      if (isUnsettled(book)) messages.push(...(await this.#settle(item, book)));
      else if (Date.now() / 1000 >= Number(book.due)) messages.push(...(await this.#end(item, book)));
    }
    return messages;
  }

  /** All offers of a round, or null if there were none. */
  book(days: number, round: number): Promise<Book | null> {
    return this.#read({ days, round, book: null });
  }

  /** Also looks after the rounds of these offers, in case nobody finished them while we were gone. */
  resume(offers: { days: number; time: number }[]) {
    for (const { days, time } of offers.slice(-RESUMED)) {
      this.#watch(days, Math.floor(time / 1000 / this.#deployment.roundSeconds));
    }
  }

  #watch(days: number, round: number) {
    const isKnown = this.#watched.some((item) => item.days === days && item.round === round);
    if (!isKnown) this.#watched.push({ days, round, book: null });
  }

  async #read(item: Round): Promise<Book> {
    const { auction } = this.#deployment.contracts;
    return (await this.#stellar.stored(auction, [key("Round", ...where(item))]))[0];
  }

  /** Reads all watched rounds again, and starts watching new ones. */
  async refresh() {
    const { roundSeconds, daySeconds, contracts } = this.#deployment;
    const now = Math.floor((await this.#stellar.now()) / roundSeconds);
    // The first time, look back as far as the longest loan could reach.
    let next = this.#latest ? this.#latest + 1 : now - Math.ceil((92 * daySeconds) / roundSeconds);
    for (; next <= now; next++) {
      for (const days of TERMS) this.#watch(days, next);
    }
    this.#latest = now;

    // Straight from the auction's storage, in one request.
    const watched = [...this.#watched];
    const stored = await this.#stellar.stored(contracts.auction, [
      ...TERMS.map((days) => key("LastRate", u32(days))),
      ...watched.map((item) => key("Round", ...where(item))),
    ]);
    this.#lastRates = stored.slice(0, TERMS.length);
    for (const [index, item] of watched.entries()) item.book = stored[TERMS.length + index];
    this.#watched = this.#watched.filter(
      ({ round, days, book }) =>
        round === this.#latest || (book && !isFinished(book, days)),
    );
  }

  /** The test borrower joins as soon as someone offers to lend. */
  async #borrow({ days, round }: Round, book: Book) {
    if (!book.lends.length || book.borrows.some(({ who }) => who === this.#house)) return;
    // Somewhere from 4% to 5%, a bit more for 90 days.
    const rate = 400 + ((round * 37) % 101) + (days === 90 ? 25 : 0);
    await this.#call("borrow", [address(this.#house), u32(days), i128(HOUSE_AMOUNT), u32(rate)]);
  }

  /** Pays out a round that has just closed. */
  async #settle(item: Round, book: Book): Promise<say.Message[]> {
    const hash = await this.#payOut(item, book);
    if (!hash) return [];
    const dueIn = Number(book.due) - Date.now() / 1000;
    return this.#tell(book.lends, ({ amount, filled, min_rate }) => {
      if (filled === 0n) return say.notLent(amount, min_rate, hash);
      const back = withInterest(filled, book.rate, item.days);
      return say.lent(filled, amount - filled, book.rate, item.days, back, dueIn, hash);
    });
  }

  /** Pays back what the test borrower owes, then pays the lenders. */
  async #end(item: Round, book: Book): Promise<say.Message[]> {
    const late = Number(book.due) + 2 * this.#deployment.daySeconds < Date.now() / 1000;
    for (const [position, { who, stage }] of book.borrows.entries()) {
      if (stage !== RUNNING) continue;
      if (who === this.#house) {
        await this.#call("repay", [...where(item), u32(position)]);
      } else if (late) {
        // Someone else's loan. Its collateral is for sale, so buy it.
        await this.#call("buy_collateral", [address(this.#house), ...where(item), u32(position)]);
      }
    }
    const after = await this.#read(item);
    if (after.repaid < after.owed) return [];
    const hash = await this.#payOut(item, after);
    if (!hash) return [];
    return this.#tell(
      book.lends.filter(({ filled }) => filled > 0n),
      ({ filled }) => {
        const back = withInterest(filled, book.rate, item.days);
        return say.repaid(back, back - filled, hash);
      },
    );
  }

  /** Pays everyone in a round, a few at a time. Returns the last transaction. */
  async #payOut(item: Round, { lends, borrows }: Book): Promise<string | undefined> {
    let hash: string | undefined;
    for (let first = 0; first < Math.max(lends.length, borrows.length); first += PAID_AT_ONCE) {
      const some = (offers: unknown[]) =>
        u32s([...offers.keys()].slice(first, first + PAID_AT_ONCE));
      hash = await this.#call("pay_out", [...where(item), some(lends), some(borrows)]);
    }
    return hash;
  }

  #tell(lends: Lend[], message: (lend: Lend) => Omit<say.Message, "to">): say.Message[] {
    return lends.flatMap((lend) => {
      const to = this.#store.ownerOf(lend.who);
      return to ? [{ to, ...message(lend) }] : [];
    });
  }

  /** Returns nothing if the contract refuses, which means someone else was first. */
  async #call(name: string, args: Parameters<Stellar["call"]>[2]) {
    try {
      return (await this.#stellar.call(this.#deployment.contracts.auction, name, args)).hash;
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      console.warn(`${name} was refused:`, error.codes);
    }
  }
}

/** How the auction names what it stores. See `Key` in its source. */
const key = (name: string, ...rest: xdr.ScVal[]) => xdr.ScVal.scvVec([symbol(name), ...rest]);
const where = ({ days, round }: Round) => [u32(days), u64(BigInt(round))];

/** The rate these offers would close at, or null. The same rule as `close` in auction.rs. */
export function closingRate(lends: Bid[], borrows: Bid[]): number | null {
  const lenders = lends.map((bid) => ({ ...bid })).sort((a, b) => a.rate - b.rate);
  const borrowers = borrows.map((bid) => ({ ...bid })).sort((a, b) => b.rate - a.rate);
  let matched: { lend: number; borrow: number } | undefined;
  while (lenders.length && borrowers.length && lenders[0].rate <= borrowers[0].rate) {
    const [lend, borrow] = [lenders[0], borrowers[0]];
    const amount = lend.amount < borrow.amount ? lend.amount : borrow.amount;
    lend.amount -= amount;
    borrow.amount -= amount;
    matched = { lend: lend.rate, borrow: borrow.rate };
    if (lend.amount === 0n) lenders.shift();
    if (borrow.amount === 0n) borrowers.shift();
  }
  if (!matched) return null;
  const low = Math.max(matched.lend, borrowers[0]?.rate ?? 0);
  const high = Math.min(matched.borrow, lenders[0]?.rate ?? Infinity);
  return low + Math.floor((high - low) / 2);
}

/** The same sum as the contract: simple interest, rounded down. */
const withInterest = (amount: bigint, rate: number, days: number) =>
  amount + (amount * BigInt(rate) * BigInt(days)) / 3_650_000n;

const isUnsettled = ({ lends, borrows }: Book) =>
  borrows.some(({ stage }) => stage === OFFERED) ||
  lends.some(({ amount, filled, paid }) => paid < amount - filled);

const isFinished = (book: Book, days: number) =>
  book.due > 0n &&
  !isUnsettled(book) &&
  book.lends.every(
    ({ amount, filled, paid }) => paid === amount - filled + withInterest(filled, book.rate, days),
  );
