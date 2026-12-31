// Mailboxes on the page, for trying everything without using a real address.
// What people write here is signed by our own test provider and then handled
// exactly like real email.

import type { Step } from "./letter.ts";
import { Refusal } from "./limit.ts";
import type { Line, Message } from "./messages.ts";
import type { Provider } from "./provider.ts";
import type { Relay } from "./relay.ts";
import type { Sealed } from "./seal.ts";

export interface Letter extends Omit<Message, "to"> {
  time: number;
  /** The email this answers: its subject, its headers, and what the ledger saw. */
  about?: { subject: string; original: string; sealed?: Sealed } | Line["about"];
}

type Holdings = ReturnType<Relay["holdings"]>;

const LETTERS_KEPT = 50;
/** How long to believe what we last read about an account, in milliseconds. */
const FRESH = 10_000;

export class Practice {
  readonly #provider: Provider;
  readonly #relay: Relay;
  readonly #payTo: string;
  readonly #before: (account: string) => Line[];
  readonly #boxes = new Map<string, Letter[]>();
  readonly #holdings = new Map<string, { read: Holdings; time: number }>();

  /** `before` tells what an account did before we were started. */
  constructor(
    provider: Provider,
    relay: Relay,
    payTo: string,
    before: (account: string) => Line[],
  ) {
    this.#provider = provider;
    this.#relay = relay;
    this.#payTo = payTo;
    this.#before = before;
  }

  /** Practice addresses are long and random, so nobody can use someone else's. */
  isGuest(address: string): boolean {
    return /^guest-[a-z0-9]{12}@/.test(address) && this.isOurs(address);
  }

  isOurs(address: string): boolean {
    return address.endsWith(`@${this.#provider.domain}`);
  }

  /** Sends an email from a practice address. The answers go to its mailbox. */
  async write(from: string, subject: string, report?: (step: Step) => void) {
    if (!this.isGuest(from)) throw new Refusal("That isn't a practice address.");
    if (!subject.trim() || subject.length > 200 || !/^[ -~]*$/.test(subject)) {
      throw new Refusal("Write a subject of up to 200 plain letters.");
    }
    const raw = this.#provider.write(from, this.#payTo, subject);
    const [original] = raw.toString("latin1").replaceAll("\r\n", "\n").split("\n\n");
    const { messages, sealed } = await this.#relay.handle(raw, report);
    // Practice emails never reach real inboxes, or anyone could use us for spam.
    this.deliver(messages.filter(({ to }) => to === from), { subject, original, sealed });
    this.deliver(messages.filter(({ to }) => to !== from && this.isOurs(to)));
  }

  deliver(messages: Message[], about?: Letter["about"]) {
    for (const { to, ...message } of messages) {
      const letter = { ...message, time: Date.now(), about };
      const others = this.#box(to).filter(({ hash }) => !hash || hash !== letter.hash);
      this.#boxes.set(to, [letter, ...others].slice(0, LETTERS_KEPT));
      this.#holdings.delete(to);
    }
  }

  /** Letters are gone after a restart. What Stellar knows about the account stands in for them. */
  #box(address: string): Letter[] {
    const box = this.#boxes.get(address);
    if (box) return box;
    const account = this.#relay.accountOf(address);
    // The code of a confirm email is gone as well, so there is no use in asking for it.
    return account ? this.#before(account).filter(({ hash }) => hash) : [];
  }

  /** A guest's letters since `after`, and what is in their account now. */
  async read(address: string, after: number) {
    if (!this.isGuest(address)) return { letters: [], account: null };
    const account = await this.#look(address);
    if (account && !this.#boxes.has(address)) this.#boxes.set(address, this.#box(address));
    const letters = this.#box(address).filter(({ time }) => time > after);
    return { letters, account };
  }

  /** Pages ask every few seconds, which is more often than we want to ask Stellar. */
  #look(address: string): Holdings {
    const last = this.#holdings.get(address);
    if (last && Date.now() - last.time < FRESH) return last.read;
    const read = this.#relay.holdings(address);
    this.#holdings.set(address, { read, time: Date.now() });
    const forget = () => this.#holdings.delete(address);
    read.then((found) => found ?? forget(), forget);
    return read;
  }
}
