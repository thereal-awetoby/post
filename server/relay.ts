// Carries emails to Stellar and answers them.
//
// The relay can lose or delay an email, but it has no way to change one or to
// move anyone's money by itself: the contracts check the provider's signature.

import { createPublicKey, randomBytes, verify } from "node:crypto";
import { xdr } from "@stellar/stellar-sdk";
import { type Deployment, sha256 } from "./deploy.ts";
import { readHeaders, type SignedBlock, signedBlock } from "./dkim.ts";
import type { LookUpKey } from "./keys.ts";
import type { Letter, Reader, Step } from "./letter.ts";
import { Limit } from "./limit.ts";
import * as say from "./messages.ts";
import type { Rounds } from "./rounds.ts";
import type { Sealed } from "./seal.ts";
import {
  address,
  bytes,
  i128,
  Refused,
  type Sent,
  type Stellar,
  symbol,
  u32,
} from "./stellar.ts";
import type { Store } from "./store.ts";

export interface Answer {
  messages: say.Message[];
  /** The sender's account, if the email could be read. */
  account?: string;
  /** What the ledger got to see of the email, if it was used for something. */
  sealed?: Sealed;
}

const NEEDS_CONFIRM = 123;

export class Relay {
  readonly #stellar: Stellar;
  readonly #deployment: Deployment;
  readonly #lookUpKey: LookUpKey;
  readonly #reader: Reader;
  readonly #store: Store;
  readonly #rounds: Rounds;
  readonly #limit = new Limit(30, 600);

  constructor(
    stellar: Stellar,
    deployment: Deployment,
    lookUpKey: LookUpKey,
    reader: Reader,
    store: Store,
    rounds: Rounds,
  ) {
    this.#stellar = stellar;
    this.#deployment = deployment;
    this.#lookUpKey = lookUpKey;
    this.#reader = reader;
    this.#store = store;
    this.#rounds = rounds;
  }

  /**
   * Asks the mail contract about a letter, without acting on it. Returns the
   * number of the error it gives, or null if it would accept the letter.
   */
  async refusalOf(letter: xdr.ScVal): Promise<number | null> {
    try {
      await this.#read("mail", "read", letter);
      return null;
    } catch (error) {
      if (error instanceof Refused) return error.codes.at(-1) ?? 0;
      throw error;
    }
  }

  accountOf(email: string): string | undefined {
    return this.#store.accountOf(email);
  }

  /** What someone has in their account, on offer and lent out. Null if it isn't open. */
  async holdings(email: string) {
    const account = this.accountOf(email);
    const found = account ? await this.look(account) : null;
    return found && { ...found, code: this.#reader.codeOf(email) };
  }

  /** The same for one of our accounts. Everyone can see this much on Stellar. */
  async look(account: string) {
    if (!this.#store.ownerOf(account)) return null;
    const { usd } = this.#deployment.contracts;
    const key = xdr.ScVal.scvVec([symbol("Balance"), address(account)]);
    const [entry]: ({ amount: bigint } | null)[] = await this.#stellar.stored(usd, [key]);
    const positions = this.#rounds.positions(account);
    return entry && { account, balance: entry.amount, positions };
  }

  /** Shows the mail contract that we are still here. */
  async checkIn() {
    await this.#call("mail", "check_in", []);
  }

  /** Does what a raw email asks for. Returns the emails to send in response. */
  async handle(raw: Buffer, report?: (step: Step) => void): Promise<Answer> {
    // Never answer mail that is automatic, wasn't written to us, or may not be
    // from who it says.
    const signed = signedBlock(raw);
    const { payTo } = this.#deployment;
    if (!signed || isAutomatic(raw) || !field(signed, "to").toLowerCase().includes(payTo)) {
      return { messages: [] };
    }
    const key = await this.#lookUpKey(signed.domain, signed.selector);
    if (!key || !isGenuine(signed, key)) return { messages: [] };

    const email = { headers: signed.block, key, signature: signed.signature };
    const from = field(signed, "from").replace(/^.*<|>$/g, "");
    const subject = field(signed, "subject");
    this.#limit.count(from.toLowerCase());
    report?.("signed");
    const messages: say.Message[] = [];
    try {
      const letter = await this.#reader.read(email, from);
      letter.report = report;
      const { account, action } = letter.order;
      this.#store.setOwner(account, from);
      const isNew = !(await this.#stellar.exists(account));
      if (isNew) messages.push(await this.#open(letter, from));
      if (!isNew || action[0] !== "Balance") {
        messages.push(...(await this.#carryOut(letter, from, subject)));
      }
      return { messages, account, sealed: letter.sealed };
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      const answer = say.refusal(error.codes, subject);
      if (answer) messages.push({ to: from, ...answer });
      else console.error("Didn't answer an email:", error.codes, error.message.split("\n")[0]);
      return { messages };
    }
  }

  /** Someone's first email opens their account, whatever else it asks for. */
  async #open({ order }: Letter, from: string): Promise<say.Message> {
    const { hash } = await this.#call("faucet", "open", [bytes(order.name)]);
    const balance = await this.#balance(order.account);
    const answer = say.opened(balance, hash, this.#reader.codeOf(from));
    return { to: from, ...answer, account: order.account };
  }

  async #carryOut(letter: Letter, from: string, subject: string): Promise<say.Message[]> {
    const { account, action } = letter.order;
    if (action[0] === "Balance") {
      await this.#rounds.refresh();
      const positions = this.#rounds.positions(account);
      const code = this.#reader.codeOf(from);
      const answer = say.balance(await this.#balance(account), positions, code);
      return [{ to: from, ...answer, account }];
    }

    if (action[0] === "Cancel") {
      const { hash } = await this.#call("auction", "cancel", [address(account)], letter);
      await this.#rounds.refresh();
      return [{ to: from, ...say.cancelled(await this.#balance(account), hash) }];
    }

    if (action[0] === "Confirm") {
      const args = [address(account), bytes(action[1])];
      const payment = await this.#read("mail", "held", ...args);
      if (!payment) return [{ to: from, ...say.nothingHeld() }];
      const to = this.#store.ownerOf(payment.to) ?? payment.to;
      return this.#pay(letter, payment.to, payment.amount, { from, to });
    }

    const amount = action[2];
    const balance = await this.#balance(account);
    if (amount > balance) return [{ to: from, ...say.tooMuch(balance) }];

    if (action[0] === "Lend") {
      const [, days, , minRate] = action;
      const args = [address(account), u32(days), i128(amount), u32(minRate)];
      const { hash, result } = await this.#call("auction", "lend", args, letter);
      await this.#rounds.refresh();
      const closesIn = this.#rounds.closesIn(result);
      return [{ to: from, ...say.offered(amount, days, minRate, closesIn, hash) }];
    }

    const to = subject.replace(/^.* /, "");
    if (to.includes("@")) this.#store.setOwner(action[1], to);
    try {
      return await this.#pay(letter, action[1], amount, { from, to });
    } catch (error) {
      if (!(error instanceof Refused && error.codes.includes(NEEDS_CONFIRM))) throw error;
    }
    // 80 random bits, in letters and digits that survive any mail app.
    const code = BigInt(`0x${randomBytes(10).toString("hex")}`).toString(36).padStart(16, "0");
    const approval = await letter.approval();
    letter.report?.("sealed");
    await this.#call("mail", "hold", [approval, bytes(sha256(code))]);
    const known = await this.#hasPaid(account, action[1]);
    return [{ to: from, ...say.askToConfirm(amount, to, code, known) }];
  }

  async #pay(
    letter: Letter,
    recipient: string,
    amount: bigint,
    names: { from: string; to: string },
  ): Promise<say.Message[]> {
    const { account } = letter.order;
    const args = [address(account), address(recipient), i128(amount)];
    const { hash } = await this.#call("usd", "transfer", args, letter);
    const left = await this.#balance(account);
    const messages = [{ to: names.from, ...say.sent(amount, names.to, left, hash) }];
    if (names.to.includes("@")) {
      messages.push({ to: names.to, ...say.received(amount, names.from, hash) });
    }
    return messages;
  }

  #balance(account: string): Promise<bigint> {
    return this.#read("usd", "balance", address(account));
  }

  #hasPaid(account: string, to: string): Promise<boolean> {
    return this.#read("mail", "has_paid", address(account), address(to));
  }

  #read(contract: keyof Deployment["contracts"], ...rest: Tail<Stellar["read"]>) {
    return this.#stellar.read(this.#deployment.contracts[contract], ...rest);
  }

  #call(contract: keyof Deployment["contracts"], ...rest: Tail<Stellar["call"]>): Promise<Sent> {
    return this.#stellar.call(this.#deployment.contracts[contract], ...rest);
  }
}

type Tail<F> = F extends (first: any, ...rest: infer R) => any ? R : never;

/** Out-of-office replies, newsletters and the like, which nobody typed. */
function isAutomatic(raw: Buffer): boolean {
  return readHeaders(raw).some(
    ({ name, value }) =>
      (name === "auto-submitted" && !/^\s*no\b/i.test(value)) ||
      (name === "precedence" && /bulk|junk|list|auto/i.test(value)) ||
      name === "list-id",
  );
}

function isGenuine({ block, signature }: SignedBlock, key: Buffer): boolean {
  const jwk = { kty: "RSA", n: key.toString("base64url"), e: "AQAB" };
  return verify("RSA-SHA256", block, createPublicKey({ key: jwk, format: "jwk" }), signature);
}

/** A header from the part of the email that the provider signed. */
function field({ block }: SignedBlock, name: string): string {
  const row = block.toString("latin1").split("\r\n").find((row) => row.startsWith(`${name}:`));
  return row?.slice(name.length + 1) ?? "";
}
