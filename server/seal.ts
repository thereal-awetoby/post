// Seals letters: turns a signed email into a proof of what it asks for, and of
// nothing else about it. The email stays here. circuit/ says what gets proven.

import { readFileSync } from "node:fs";
import { Noir } from "@noir-lang/noir_js";
import { StrKey, type xdr } from "@stellar/stellar-sdk";
import { poseidon2Hash } from "@zkpassport/poseidon2";
import { sha256, USD } from "./deploy.ts";
import type { Email, Letter, Order, Reader } from "./letter.ts";
import type { Prover } from "./prover.ts";
import {
  address,
  bytes,
  type Call,
  record,
  Refused,
  type Stellar,
  u32,
  u64,
  variant,
} from "./stellar.ts";

/** What the ledger gets to see, as in the mail contract. Bytes are in hex. */
export interface Sealed {
  proof: string;
  /** The sender's mail provider: its public key, and its domain. */
  key: string;
  domain: string;
  signed_at: number;
  /** The name of the sender's account. */
  name: string;
  /** Only this email has it. */
  id: string;
  request: Request;
}

/** Amounts are in cents, rates in hundredths of a percent. */
type Request =
  | ["Cancel"]
  | ["Send", ["Email", string, string] | ["Stellar", string], number]
  | ["Lend", number, number, number]
  | ["Confirm", string]
  // Approves nothing, so it is never proven, and the contract doesn't know it.
  | ["Balance"];

/** What the circuit returns, as numbers in text. */
interface Facts {
  account: string;
  id: string;
  signed_at: string;
  order: string[];
}

const MAX_BLOCK = 1024;
const MAX_ADDRESS = 62;
/** Letters in one of the circuit's numbers. */
const WORD = 31;
/** What each hash is for, as in circuit/src/account.nr. */
const [SECRET, CODE] = [1n, 2n];

/** The mail contract's error for what the circuit says when it refuses. */
const ERRORS: Record<string, number> = {
  "unusual name": 101,
  copied: 104,
  "bad address": 105,
  "not to us": 109,
  "not a command": 120,
  "too long": 120,
};

/** What it takes to find the account that belongs to an address. */
export interface Codes {
  /** The code that the account of this address is named with. */
  of(address: string): bigint;
  /** What all codes are made from. Only letters that pay an email address need it. */
  secret: bigint;
  /** What the mail contract knows about the secret. */
  commitment: bigint;
}

/** Everyone's codes, for the relay. */
export function allCodes(from: Buffer): Codes {
  const secret = toNumber(from);
  return {
    of: (address) => poseidon2Hash([CODE, secret, ...words(normal(address))]),
    secret,
    commitment: poseidon2Hash([SECRET, secret]),
  };
}

/** The code of one account, for its owner. */
export const ownCode = (code: string, commitment: Buffer): Codes => ({
  of: () => toNumber(Buffer.from(code, "hex")),
  secret: 0n,
  commitment: toNumber(commitment),
});

export class Sealer implements Reader {
  readonly #circuit = new Noir(JSON.parse(readFileSync("circuit/letter.json", "utf8")));
  readonly #stellar: Stellar;
  readonly #mail: string;
  readonly #payTo: string;
  readonly #prover: Prover;
  readonly #codes: Codes;

  constructor(stellar: Stellar, mail: string, payTo: string, prover: Prover, codes: Codes) {
    this.#stellar = stellar;
    this.#mail = mail;
    this.#payTo = payTo;
    this.#prover = prover;
    this.#codes = codes;
  }

  codeOf(address: string): string {
    return toBytes(this.#codes.of(address)).toString("hex");
  }

  async read(email: Email, from: string): Promise<Letter> {
    // The circuit takes any key. Which ones count is up to the contract.
    const domain = from.toLowerCase().replace(/^.*@/, "");
    const trusted = await this.#ask("is_key_hash_valid", sha256(domain), sha256(email.key));
    if (!trusted) throw new Refused("unknown key", [107]);

    const { facts, witness } = await this.#execute(email, from);
    const request = toRequest(facts.order.map(BigInt));
    const name = toBytes(BigInt(facts.account));
    const [account, action] = await Promise.all([this.#accountOf(name), this.#actionOf(request)]);
    const unproven = {
      key: email.key.toString("hex"),
      domain,
      signed_at: Number(facts.signed_at),
      name: name.toString("hex"),
      id: toBytes(BigInt(facts.id)).toString("hex"),
      request,
    };
    return new SealedLetter({ name, account, action }, unproven, () => this.#prover.prove(witness));
  }

  /** Runs the circuit, which finds out whether the email can be proven. */
  async #execute(email: Email, from: string) {
    if (email.headers.length > MAX_BLOCK || from.length > MAX_ADDRESS) throw refusal("too long");
    try {
      const inputs = toInputs(email, from, this.#payTo, this.#codes);
      const { witness, returnValue } = await this.#circuit.execute(inputs);
      return { witness, facts: returnValue as unknown as Facts };
    } catch (error) {
      const reason = /^Circuit execution failed: (.*)|^Cannot satisfy constraint/.exec(
        (error as Error).message,
      );
      throw reason ? refusal(reason[1] ?? "malformed") : error;
    }
  }

  #accountOf(name: Buffer): Promise<string> {
    return this.#ask("address_of", name);
  }

  #ask(name: string, ...args: Buffer[]) {
    return this.#stellar.read(this.#mail, name, ...args.map(bytes));
  }

  async #actionOf(request: Request): Promise<Order["action"]> {
    switch (request[0]) {
      case "Send": {
        const [, [kind, to, domain], cents] = request;
        if (kind === "Email") {
          // The contract would refuse it too, but couldn't say what is wrong.
          if (/[^a-z0-9.-]/.test(domain)) throw refusal("not a command");
          return ["Send", await this.#accountOf(Buffer.from(to, "hex")), units(cents)];
        }
        const exists = StrKey.isValidContract(to) || StrKey.isValidEd25519PublicKey(to);
        if (!exists) throw refusal("bad address");
        return ["Send", to, units(cents)];
      }
      case "Lend": {
        const [, days, cents, minRate] = request;
        return ["Lend", days, units(cents), minRate];
      }
      case "Confirm":
        return ["Confirm", sha256(Buffer.from(request[1], "hex"))];
      default:
        return request;
    }
  }
}

class SealedLetter implements Letter {
  readonly order: Order;
  sealed?: Sealed;
  readonly #unproven: Omit<Sealed, "proof">;
  readonly #prove: () => Promise<Buffer>;

  constructor(order: Order, unproven: Omit<Sealed, "proof">, prove: () => Promise<Buffer>) {
    this.order = order;
    this.#unproven = unproven;
    this.#prove = prove;
  }

  async approval(): Promise<xdr.ScVal> {
    this.sealed ??= { ...this.#unproven, proof: (await this.#prove()).toString("hex") };
    return toScVal(this.sealed);
  }
}

/** What the circuit takes: see `main` in circuit/src/main.nr. */
export function toInputs(email: Email, from: string, payTo: string, codes: Codes) {
  const { headers, key, signature } = email;
  const modulus = toNumber(key);
  return {
    block: [...Buffer.concat([headers], MAX_BLOCK)],
    length: headers.length,
    signature: split(toNumber(signature), 120n, 18),
    modulus: split(modulus, 120n, 18),
    // Lets the circuit divide by the modulus.
    reduction: split((1n << 4102n) / modulus, 120n, 18),
    code: toHex(codes.of(from)),
    secret: toHex(codes.secret),
    key: split(modulus, 240n, 9),
    pay_to: words(payTo).map(toHex),
    secret_commitment: toHex(codes.commitment),
  };
}

/** What the mail contract has to know about the secret. */
export const commitment = (secret: Buffer) => toBytes(allCodes(secret).commitment);

export function toScVal(letter: Sealed): xdr.ScVal {
  return variant(
    "Sealed",
    record({
      proof: hex(letter.proof),
      key: hex(letter.key),
      domain: bytes(Buffer.from(letter.domain)),
      signed_at: u64(BigInt(letter.signed_at)),
      name: hex(letter.name),
      id: hex(letter.id),
      request: requestToScVal(letter.request),
    }),
  );
}

/** Finds the letter in a call that is on the ledger: it approved the call, or was handed over. */
export function sealedIn({ args, approval }: Call): Sealed | null {
  const [kind, letter] = approval ?? args[0] ?? [];
  if (kind !== "Sealed") return null;
  const { proof, key, domain, signed_at, name, id, request } = letter;
  return {
    proof: inHex(proof),
    key: inHex(key),
    domain: inText(domain),
    signed_at: Number(signed_at),
    name: inHex(name),
    id: inHex(id),
    request: plain(request),
  };
}

/** Bytes become hex, except for the name of a mail provider. */
function plain(request: any[]): Request {
  const [kind, first, cents] = request;
  if (kind === "Confirm") return [kind, inHex(first)];
  if (kind !== "Send" || first[0] !== "Email") return request as Request;
  const [type, to, domain] = first;
  return [kind, [type, inHex(to), inText(domain)], cents];
}

const inHex = (value: Uint8Array) => Buffer.from(value).toString("hex");
const inText = (value: Uint8Array) => Buffer.from(value).toString();

function requestToScVal(request: Request): xdr.ScVal {
  switch (request[0]) {
    case "Send": {
      const [, to, cents] = request;
      const recipient =
        to[0] === "Email"
          ? variant("Email", hex(to[1]), bytes(Buffer.from(to[2])))
          : variant("Stellar", address(to[1]));
      return variant("Send", recipient, u32(cents));
    }
    case "Lend": {
      const [, days, cents, minRate] = request;
      return variant("Lend", u32(days), u32(cents), u32(minRate));
    }
    case "Confirm":
      return variant("Confirm", hex(request[1]));
    default:
      return variant(request[0]);
  }
}

/** Takes the six numbers that the circuit describes an order with. */
function toRequest([kind, amount, a, b, half, otherHalf]: bigint[]): Request {
  const cents = Number(amount);
  switch (kind) {
    case 1n:
      return ["Cancel"];
    case 2n:
      if (!half) return ["Send", ["Email", toBytes(a).toString("hex"), toText(b)], cents];
      return ["Send", ["Stellar", `${toBytes(half, 28)}${toBytes(otherHalf, 28)}`], cents];
    case 3n:
      return ["Lend", Number(a), cents, Number(b)];
    case 4n:
      return ["Confirm", toBytes(amount, 16).toString("hex")];
    default:
      return ["Balance"];
  }
}

/** The form of an address that names its account: see `Address` in the circuit. */
function normal(address: string): string {
  const [local, domain] = address.toLowerCase().split("@");
  const plain = domain === "gmail.com" ? local.replace(/\+.*/, "").replaceAll(".", "") : local;
  return `${plain}@${domain}`;
}

const refusal = (reason: string) =>
  new Refused(reason, reason in ERRORS ? [ERRORS[reason]] : []);
const units = (cents: number) => (BigInt(cents) * USD) / 100n;
const hex = (value: string) => bytes(Buffer.from(value, "hex"));

const toHex = (value: bigint) => `0x${value.toString(16)}`;
const toNumber = (value: Buffer) => BigInt(`0x${value.toString("hex")}`);
const toBytes = (value: bigint, length = 32) =>
  Buffer.from(value.toString(16).padStart(2 * length, "0"), "hex");
const toText = (value: bigint) => toBytes(value, WORD).toString("latin1").replace(/\0+$/, "");

/** An address as the two numbers that the circuit takes it for. */
function words(address: string): bigint[] {
  const padded = Buffer.concat([Buffer.from(address, "latin1")], MAX_ADDRESS);
  return [padded.subarray(0, WORD), padded.subarray(WORD)].map(toNumber);
}

/** Cuts a number into parts of so many bits, lowest first. */
function split(value: bigint, bits: bigint, count: number): string[] {
  const part = (_: unknown, i: number) => (value >> (bits * BigInt(i))) & ((1n << bits) - 1n);
  return Array.from({ length: count }, part).map(toHex);
}
