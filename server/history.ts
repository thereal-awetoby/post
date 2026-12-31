// What came into people's accounts and what went out of them, as Stellar
// recorded it. Its servers only remember a week, so we keep the lines in a file.
// They are public facts: whose account is whose isn't among them.

import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Deployment } from "./deploy.ts";
import { type Line, line } from "./messages.ts";
import type { Rounds } from "./rounds.ts";
import type { Report, Stellar } from "./stellar.ts";

/** Dollars that moved, or that wait for a confirm email. */
export interface Entry {
  /** Later ones have a higher ID. */
  id: string;
  /** In milliseconds. */
  time: number;
  hash: string;
  what: "opened" | "paid" | "held" | "offered" | "cancelled" | "unused" | "repaid";
  from?: string;
  to: string;
  amount: bigint;
  /** The term of an offer or a loan, and its rate. */
  days?: number;
  rate?: number;
  interest?: bigint;
}

const HOUR = 3_600_000;
const SHOWN = 50;

export class History {
  readonly #stellar: Stellar;
  readonly #contracts: Deployment["contracts"];
  readonly #rounds: Rounds;
  readonly #path?: string;
  readonly #lines = new Map<string, Entry[]>();
  #newest = "";
  #cursor?: string;

  /** Without a path, everything is forgotten when the program ends. */
  constructor(stellar: Stellar, { contracts }: Deployment, rounds: Rounds, path?: string) {
    this.#stellar = stellar;
    this.#contracts = contracts;
    this.#rounds = rounds;
    this.#path = path;
    if (!path) return;
    mkdirSync(dirname(path), { recursive: true });
    for (const row of readFileSync(path, { encoding: "utf8", flag: "a+" }).split("\n")) {
      const entry = parse(row);
      if (entry) this.#add(entry);
    }
  }

  /** The latest lines of an account, newest first. `nameOf` says who another one belongs to. */
  of(account: string, nameOf = (other: string) => other): Line[] {
    const all = this.#lines.get(account) ?? [];
    return all
      .filter((entry) => entry.what !== "held" || isWaiting(entry, account, all))
      .slice(-SHOWN)
      .reverse()
      .map((entry) => line(entry, account, nameOf, letterOf(entry, all)));
  }

  /** Every offer to lend, the oldest first. */
  offers(): { days: number; time: number }[] {
    return [...this.#lines.values()]
      .flat()
      .flatMap(({ what, days, time }) => (what === "offered" && days ? [{ days, time }] : []))
      .sort((a, b) => a.time - b.time);
  }

  /** Reads what is new. The first time, that is all of the last week. */
  async read() {
    const cursor = this.#cursor;
    // If anything goes wrong, the next time starts over and skips what is known.
    this.#cursor = undefined;
    const { usd, mail } = this.#contracts;
    const next = await this.#stellar.reports([usd, mail], cursor);
    for (const report of next.reports) {
      if (report.id <= this.#newest) continue;
      const entry = await this.#understand(report);
      if (!entry) continue;
      if (this.#path) appendFileSync(this.#path, `\n${JSON.stringify(entry, digits)}`);
      this.#add(entry);
    }
    this.#cursor = next.cursor;
  }

  #add(entry: Entry) {
    this.#newest = entry.id;
    for (const account of new Set([entry.from, entry.to])) {
      if (!account || account === this.#contracts.auction) continue;
      const lines = this.#lines.get(account) ?? [];
      lines.push(entry);
      this.#lines.set(account, lines);
    }
  }

  async #understand({ id, time, hash, topics, value }: Report): Promise<Entry | null> {
    const [name, first, second] = topics;
    const base = { id, time, hash };
    if (name === "held") return { ...base, what: "held", from: first, ...value };
    // A payment to an address with a memo comes with more than the amount.
    const amount: bigint = value?.amount ?? value;
    if (name === "mint") return { ...base, what: "opened", to: first, amount };
    if (name !== "transfer") return null;

    const { auction } = this.#contracts;
    const paid: Entry = { ...base, what: "paid", from: first, to: second, amount };
    const lender = first === auction ? second : second === auction ? first : null;
    if (!lender) return paid;
    // The borrowers, who aren't our accounts.
    if (!lender.startsWith("C")) return null;
    return { ...paid, ...(await this.#lending(lender, amount, hash)) };
  }

  /** Why money went into the auction, or came out of it. */
  async #lending(lender: string, amount: bigint, hash: string): Promise<Partial<Entry>> {
    const call = await this.#stellar.callIn(hash);
    if (call?.name === "lend") {
      const [, days, , rate] = call.args;
      return { what: "offered", days, rate };
    }
    if (call?.name === "cancel") return { what: "cancelled" };
    if (call?.name !== "pay_out") return {};

    const [days, round] = call.args;
    const book = await this.#rounds.book(days, Number(round));
    const own = (book?.lends ?? []).filter(({ who }) => who === lender);
    const unused = own.find((lend) => amount === lend.amount - lend.filled);
    if (unused) return { what: "unused", days, rate: unused.min_rate };
    const repaid = own.find(
      ({ paid, filled, ...lend }) => amount === paid || amount === paid - lend.amount + filled,
    );
    const interest = repaid && repaid.paid - repaid.amount;
    return { what: "repaid", days, rate: book?.rate, interest };
  }
}

/** Whether a payment is the one that waited. A code works for an hour. */
const isMade = (paid: Entry, held: Entry) =>
  paid.what === "paid" &&
  held.what === "held" &&
  paid.from === held.from &&
  paid.to === held.to &&
  paid.amount === held.amount &&
  paid.id > held.id &&
  paid.time - held.time < HOUR;

const isWaiting = (held: Entry, account: string, all: Entry[]) =>
  held.from === account &&
  Date.now() - held.time < HOUR &&
  !all.some((entry) => isMade(entry, held));

/** Where the email went that asked for this. A payment that waited was confirmed with another. */
const letterOf = (entry: Entry, all: Entry[]) =>
  (all.findLast((held) => isMade(entry, held)) ?? entry).hash;

/** Null for a row that isn't whole, as when the disk was full. Stellar still has what it said. */
function parse(row: string): Entry | null {
  try {
    return JSON.parse(row, amounts);
  } catch {
    return null;
  }
}

// JSON has no big numbers.
const digits = (_: string, value: unknown) => (typeof value === "bigint" ? String(value) : value);
const amounts = (name: string, value: any) =>
  name === "amount" || name === "interest" ? BigInt(value) : value;
