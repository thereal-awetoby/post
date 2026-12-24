// Puts a complete, separate copy of everything on a network: tokens, auction,
// mail contract, faucet, and a borrower to lend to. Used for the live version
// (`npm run deploy`) and by the demo, which makes its own copy every time.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Address, Asset, type Keypair, Operation, xdr } from "@stellar/stellar-sdk";
import { address, bytes, i128, record, type Stellar, u64 } from "./stellar.ts";

export interface Deployment {
  rpc: string;
  passphrase: string;
  /** Where people send their emails, in lower case. */
  payTo: string;
  roundSeconds: number;
  daySeconds: number;
  contracts: Record<"mail" | "seal" | "auction" | "faucet" | "usd" | "fund", string>;
  /** Hashes of the contract code, which is stored on the ledger once. */
  wasm: Record<"account" | "auction" | "faucet" | "mail" | "seal", string>;
}

export interface Options {
  payTo: string;
  roundSeconds: number;
  daySeconds: number;
  /** Seconds before a newly added provider key counts. */
  keyDelay: number;
  /** Manages the list of provider keys. */
  admin: string;
  /** Hash of the secret that account codes are made from: see seal.ts. */
  secretCommitment: Buffer;
  /** Provider keys to trust from the start. */
  keys: { domain: string; key: Buffer }[];
  /** Holds fund tokens and borrows against them. */
  borrower: Keypair;
  /** Hashes of contract code that is on the ledger already. */
  wasm: Deployment["wasm"];
}

export const USD = 10_000_000n;
export const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest();

export async function deploy(stellar: Stellar, options: Options): Promise<Deployment> {
  const { payer, passphrase } = stellar;
  const operator = payer.publicKey();
  const { wasm, roundSeconds, daySeconds, payTo } = options;

  const usd = new Asset("USDC", operator);
  const fund = new Asset("TBILL", operator);
  for (const asset of [usd, fund]) {
    await stellar.send(Operation.createStellarAssetContract({ asset }));
  }
  const tokens = { usd: usd.contractId(passphrase), fund: fund.contractId(passphrase) };

  const auction = await create(stellar, wasm.auction, [
    record({
      admin: address(options.admin),
      day_seconds: u64(BigInt(daySeconds)),
      fund: address(tokens.fund),
      round_seconds: u64(BigInt(roundSeconds)),
      usd: address(tokens.usd),
    }),
    i128(USD),
  ]);
  const seal = await create(stellar, wasm.seal, [bytes(readFileSync("circuit/letter.vk"))]);
  const mail = await create(stellar, wasm.mail, [
    record({
      account_wasm: bytes(Buffer.from(wasm.account, "hex")),
      admin: address(options.admin),
      auction: address(auction),
      daily_limit: i128(50n * USD),
      key_delay: u64(BigInt(options.keyDelay)),
      pay_to: bytes(Buffer.from(payTo)),
      relay: address(operator),
      seal: address(seal),
      secret_commitment: bytes(options.secretCommitment),
      usd: address(tokens.usd),
    }),
    xdr.ScVal.scvVec(
      options.keys.map(({ domain, key }) =>
        xdr.ScVal.scvVec([bytes(sha256(domain)), bytes(sha256(key))]),
      ),
    ),
  ]);
  const faucet = await create(stellar, wasm.faucet, [
    address(mail),
    address(tokens.usd),
    i128(200n * USD),
  ]);
  await setUpBorrower(stellar, options.borrower, usd, fund);
  await stellar.call(tokens.usd, "set_admin", [address(faucet)]);

  return {
    rpc: stellar.rpc.serverURL.toString(),
    passphrase,
    payTo,
    roundSeconds,
    daySeconds,
    contracts: { mail, seal, auction, faucet, ...tokens },
    wasm,
  };
}

async function create(stellar: Stellar, wasmHash: string, constructorArgs: xdr.ScVal[]) {
  const { result } = await stellar.send(
    Operation.createCustomContract({
      address: new Address(stellar.payer.publicKey()),
      wasmHash: Buffer.from(wasmHash, "hex"),
      constructorArgs,
    }),
  );
  return result as string;
}

/** Gives the borrower an account, fund tokens to lock, and dollars for interest. */
async function setUpBorrower(stellar: Stellar, borrower: Keypair, usd: Asset, fund: Asset) {
  const source = borrower.publicKey();
  const transaction = await stellar.transaction([
    Operation.createAccount({ destination: source, startingBalance: "2000" }),
    Operation.changeTrust({ asset: usd, source }),
    Operation.changeTrust({ asset: fund, source }),
    Operation.payment({ destination: source, asset: usd, amount: "10000" }),
    Operation.payment({ destination: source, asset: fund, amount: "10000000" }),
  ]);
  transaction.sign(stellar.payer, borrower);
  await stellar.submit(transaction);
}
