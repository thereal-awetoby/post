// Carries emails to Stellar and answers them.
//
// The relay can lose or delay an email, but it has no way to change one or to
// move anyone's money by itself: the contracts check the provider's signature.

import { createPublicKey, randomBytes, verify } from "node:crypto";
import { xdr } from "@stellar/stellar-sdk";
import { type Deployment, sha256 } from "./deploy.ts";
import { readHeaders, type SignedBlock, signedBlock } from "./dkim.ts";
import type { LookUpKey } from "./keys.ts";
import * as say from "./messages.ts";
import type { Rounds } from "./rounds.ts";
import {
  address,
  bytes,
  type Email,
  emailToScVal,
  i128,
  Refused,
  type Sent,
  type Stellar,
  symbol,
  u32,
} from "./stellar.ts";
import type { Store } from "./store.ts";

/** What the mail contract makes of an email. */
interface Order {
  name: Buffer;
  account: string;
  action:
    | ["Balance"]
    | ["Cancel"]
    | ["Send", string, bigint]
    | ["Lend", number, bigint, number]
    | ["Confirm", Buffer];
}

const NEEDS_CONFIRM = 123;

export class Relay {
  readonly #stellar: Stellar;
  readonly #deployment: Deployment;
  readonly #lookUpKey: LookUpKey;
  readonly #store: Store;
  readonly #rounds: Rounds;

  constructor(
    stellar: Stellar,
    deployment: Deployment,
    lookUpKey: LookUpKey,
    store: Store,
    rounds: Rounds,
  ) {
    this.#stellar = stellar;
    this.#deployment = deployment;
    this.#lookUpKey = lookUpKey;
    this.#store = store;
    this.#rounds = rounds;
  }

  /**
   * Asks the mail contract about a raw email, without acting on it. Returns the
   * number of the error it gives, 0 if there is no signature to ask about, or
   * null if the contract accepts it.
   */
  async refusalOf(raw: Buffer): Promise<number | null> {
    const signed = signedBlock(raw);
    const key = signed && (await this.#lookUpKey(signed.domain, signed.selector));
    if (!signed || !key || signed.signature.length !== 256) return 0;
    const email = { headers: signed.block, key, signature: signed.signature };
    try {
      await this.#read("mail", "read", emailToScVal(email));
      return null;
    } catch (error) {
      if (error instanceof Refused) return error.codes[0] ?? 0;
      throw error;
    }
  }

  /** What someone has in their account, on offer and lent out. Null if it isn't open. */
  async holdings(email: string) {
    const account = this.#store.accountOf(email);
    if (!account) return null;
    const { usd } = this.#deployment.contracts;
    const key = xdr.ScVal.scvVec([symbol("Balance"), address(account)]);
    const [entry]: ({ amount: bigint } | null)[] = await this.#stellar.stored(usd, [key]);
    const positions = this.#rounds.positions(account);
    return entry && { account, balance: entry.amount, positions };
  }

  /** Does what a raw email asks for. Returns the emails to send in response. */
  async handle(raw: Buffer): Promise<say.Message[]> {
    // Never answer automatic mail, or mail that may not be from who it says.
    if (isAutomatic(raw)) return [];
    const signed = signedBlock(raw);
    const key = signed && (await this.#lookUpKey(signed.domain, signed.selector));
    if (!signed || !key || !isGenuine(signed, key)) return [];

    const email = { headers: signed.block, key, signature: signed.signature };
    const from = field(signed, "from").replace(/^.*<|>$/g, "");
    try {
      const order: Order = await this.#read("mail", "read", emailToScVal(email));
      this.#store.setOwner(order.account, from);
      return await this.#carryOut(order, email, from, field(signed, "subject"));
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      const answer = say.refusal(error.codes);
      return answer ? [{ to: from, ...answer }] : [];
    }
  }

  async #carryOut(
    { name, account, action }: Order,
    email: Email,
    from: string,
    subject: string,
  ): Promise<say.Message[]> {
    if (action[0] === "Balance") {
      if (await this.#stellar.exists(account)) {
        await this.#rounds.refresh();
        const positions = this.#rounds.positions(account);
        return [{ to: from, ...say.balance(await this.#balance(account), positions) }];
      }
      const { hash } = await this.#call("faucet", "open", [bytes(name)]);
      return [{ to: from, ...say.opened(await this.#balance(account), hash) }];
    }

    if (action[0] === "Cancel") {
      const { hash } = await this.#call("auction", "cancel", [address(account)], email);
      await this.#rounds.refresh();
      return [{ to: from, ...say.cancelled(await this.#balance(account), hash) }];
    }

    if (action[0] === "Confirm") {
      const args = [address(account), bytes(action[1])];
      const payment = await this.#read("mail", "held", ...args);
      if (!payment) return [{ to: from, ...say.nothingHeld() }];
      const to = this.#store.ownerOf(payment.to) ?? payment.to;
      return this.#pay(account, payment.to, payment.amount, email, { from, to });
    }

    const amount = action[2];
    const balance = await this.#balance(account);
    if (amount > balance) return [{ to: from, ...say.tooMuch(balance) }];

    if (action[0] === "Lend") {
      const [, days, , minRate] = action;
      const args = [address(account), u32(days), i128(amount), u32(minRate)];
      const { hash, result } = await this.#call("auction", "lend", args, email);
      await this.#rounds.refresh();
      const closesIn = this.#rounds.closesIn(result);
      return [{ to: from, ...say.offered(amount, days, minRate, closesIn, hash) }];
    }

    const to = subject.replace(/^.* /, "");
    if (to.includes("@")) this.#store.setOwner(action[1], to);
    try {
      return await this.#pay(account, action[1], amount, email, { from, to });
    } catch (error) {
      if (!(error instanceof Refused && error.codes.includes(NEEDS_CONFIRM))) throw error;
    }
    // 80 random bits, in letters and digits that survive any mail app.
    const code = BigInt(`0x${randomBytes(10).toString("hex")}`).toString(36).padStart(16, "0");
    await this.#call("mail", "hold", [emailToScVal(email), bytes(sha256(code))]);
    const known = await this.#hasPaid(account, action[1]);
    return [{ to: from, ...say.askToConfirm(amount, to, code, known) }];
  }

  async #pay(
    account: string,
    recipient: string,
    amount: bigint,
    email: Email,
    names: { from: string; to: string },
  ): Promise<say.Message[]> {
    const args = [address(account), address(recipient), i128(amount)];
    const { hash } = await this.#call("usd", "transfer", args, email);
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
