// An email, in a form that the contracts take as its sender's approval.
//
// It is either sealed or open. A sealed letter is a proof of what the email
// asks for: see seal.ts. An open letter is the email itself, which ends up on
// the ledger for everyone to read. It needs no prover, so the demo falls back
// to it on machines that can't run one.

import type { xdr } from "@stellar/stellar-sdk";
import type { Sealed } from "./seal.ts";
import { bytes, record, type Stellar, variant } from "./stellar.ts";

/** The part of an email that its sender's provider signed. */
export interface Email {
  headers: Buffer;
  key: Buffer;
  signature: Buffer;
}

/** What an email asks for, as in the mail contract. */
export interface Order {
  /** The name of the sender's account. */
  name: Buffer;
  account: string;
  action:
    | ["Balance"]
    | ["Cancel"]
    | ["Send", string, bigint]
    | ["Lend", number, bigint, number]
    | ["Confirm", Buffer];
}

/** How far an email has come: genuine, proven, and accepted by its account. */
export type Step = "signed" | "sealed" | "checked";

export interface Letter {
  readonly order: Order;
  /** Told about each step, for whoever waits for the answer. */
  report?: (step: Step) => void;
  /** What the ledger got to see. Only there after a sealed letter was used. */
  readonly sealed?: Sealed;
  /** What the sender's account takes in place of a signature. */
  approval(): Promise<xdr.ScVal>;
}

export interface Reader {
  /** Throws `Refused` if the contracts wouldn't take this email. */
  read(email: Email, from: string): Promise<Letter>;
  /** The code of someone's account, or null if it is named without one. */
  codeOf(address: string): string | null;
}

/** Leaves the reading to the mail contract. */
export class OpenReader implements Reader {
  readonly #stellar: Stellar;
  readonly #mail: string;

  constructor(stellar: Stellar, mail: string) {
    this.#stellar = stellar;
    this.#mail = mail;
  }

  async read(email: Email): Promise<Letter> {
    const approval = open(email);
    const order = await this.#stellar.read(this.#mail, "read", approval);
    return { order, approval: async () => approval };
  }

  codeOf() {
    return null;
  }
}

export function open({ headers, key, signature }: Email): xdr.ScVal {
  const email = { headers: bytes(headers), key: bytes(key), signature: bytes(signature) };
  return variant("Open", record(email));
}
