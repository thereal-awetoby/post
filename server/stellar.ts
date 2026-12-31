// Talks to Stellar: reads contracts, and sends transactions that are approved
// either by the key that pays for them or by a letter.

import {
  Account,
  Address,
  authorizeEntry,
  Contract,
  Keypair,
  nativeToScVal,
  Operation,
  rpc,
  scValToNative,
  SorobanDataBuilder,
  type Transaction,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import type { Letter } from "./letter.ts";

export interface Sent {
  hash: string;
  // Whatever the contract function returned.
  result: any;
}

/** Something that a contract made public while it was called. */
export interface Report {
  /** These grow, so they also tell which of two was first. */
  id: string;
  /** In milliseconds. */
  time: number;
  hash: string;
  // Its name comes first.
  topics: any[];
  value: any;
}

/** A call that is on the ledger. */
export interface Call {
  name: string;
  args: any[];
  /** What an account gave in place of a signature, if one had to approve the call. */
  approval?: any;
}

/** A contract refused a call, or would. */
export class Refused extends Error {
  /** The error numbers, from the innermost call out. Each contract has its own range. */
  readonly codes: number[];

  constructor(reason: string, codes: number[]) {
    super(reason);
    this.codes = codes;
  }
}

/**
 * A transaction that was fine when we checked it, but didn't make it: the
 * network was busy, or something changed in between, such as a round ending.
 * These leave no trace, so it is safe to try again.
 */
class Overtaken extends Error {}

/** A call that someone else would have to sign. */
export class NotOurs extends Error {}
const ATTEMPTS = 3;

/** How long an approval stays valid while the transaction is on its way. */
const VALID_LEDGERS = 60;

/** What Stellar calls the approval of whoever sends the transaction. */
const OUR_OWN = "sorobanCredentialsSourceAccount";

export class Stellar {
  readonly rpc: rpc.Server;
  readonly passphrase: string;
  /** Pays the network fees. */
  readonly payer: Keypair;
  #queue: Promise<unknown> = Promise.resolve();
  /** The number of our last transaction, and the ledger it is in. */
  #sequence?: string;
  #ledger = 0;

  constructor(rpcUrl: string, passphrase: string, payer: Keypair) {
    this.rpc = new rpc.Server(rpcUrl);
    this.passphrase = passphrase;
    this.payer = payer;
  }

  /** The time on the ledger, which is a few seconds behind the clock. */
  async now(): Promise<number> {
    return Number((await patiently(() => this.rpc.getLatestLedger())).closeTime);
  }

  /** True if there is a contract at this address. */
  async exists(contract: string): Promise<boolean> {
    const [instance] = await this.#entries(contract, [xdr.ScVal.scvLedgerKeyContractInstance()]);
    return instance !== undefined;
  }

  /** Reads what a contract has stored under these keys, null where there is nothing. */
  async stored(contract: string, keys: xdr.ScVal[]): Promise<any[]> {
    const entries = await this.#entries(contract, keys);
    return entries.map((entry) => entry && scValToNative(entry.val)).map((value) => value ?? null);
  }

  /** Calls a contract without sending a transaction. */
  async read(contract: string, name: string, ...args: xdr.ScVal[]): Promise<any> {
    const call = new Contract(contract).call(name, ...args);
    const simulation = await this.#simulate(await this.transaction([call]));
    return simulation.result && scValToNative(simulation.result.retval);
  }

  /**
   * What these contracts have reported since `cursor`, or in the last week. That
   * is as far back as Stellar's servers go.
   */
  async reports(contracts: string[], cursor?: string) {
    const filters = [{ type: "contract" as const, contractIds: contracts }];
    const reports: Report[] = [];
    // The very oldest could be gone by the time we ask for it.
    const oldest = cursor ? 0 : (await patiently(() => this.rpc.getHealth())).oldestLedger + 60;
    for (;;) {
      const from = cursor ? { cursor } : { startLedger: oldest };
      const page = await patiently(() => this.rpc.getEvents({ ...from, filters, limit: 1_000 }));
      for (const { id, ledgerClosedAt, txHash, topic, value } of page.events) {
        const topics = topic.map((entry) => scValToNative(entry));
        const time = Date.parse(ledgerClosedAt);
        reports.push({ id, time, hash: txHash, topics, value: scValToNative(value) });
      }
      cursor = page.cursor;
      // A cursor starts with its ledger. One answer covers 10,000 of them at most.
      if (BigInt(cursor.split("-")[0]) >> 32n >= page.latestLedger) return { reports, cursor };
    }
  }

  /** What a transaction called, and how. Null if Stellar's servers forgot it. */
  async callIn(hash: string): Promise<Call | null> {
    // The server that answers may be a bit behind the one that told us about it.
    for (let tries = 0; tries < 10; tries++) {
      const found = await patiently(() => this.rpc.getTransaction(hash));
      if (found.status === "NOT_FOUND") {
        await sleep(500);
        continue;
      }
      const envelope = found.envelopeXdr;
      const body = envelope.type === "envelopeTypeTx" && envelope.v1.tx.operations[0].body;
      if (!body || body.type !== "invokeHostFunction") return null;
      const { hostFunction, auth } = body.invokeHostFunctionOp;
      if (hostFunction.type !== "hostFunctionTypeInvokeContract") return null;
      const { functionName, args } = hostFunction.invokeContract;
      const [approval] = auth.flatMap(({ credentials }) => signatureIn(credentials) ?? []);
      return {
        name: String(functionName),
        args: args.map((arg) => scValToNative(arg)),
        approval: approval && scValToNative(approval),
      };
    }
    return null;
  }

  /** Calls a contract. `letter` approves it for the email account it is about. */
  call(contract: string, name: string, args: xdr.ScVal[], letter?: Letter): Promise<Sent> {
    return this.send(new Contract(contract).call(name, ...args), letter);
  }

  /** Sends one operation. Calls wait for each other, since each needs the next number. */
  send(operation: xdr.Operation, letter?: Letter): Promise<Sent> {
    const sent = this.#queue.then(() => this.#send(operation, letter));
    this.#queue = sent.catch(() => {});
    return sent;
  }

  async #send(operation: xdr.Operation, letter?: Letter): Promise<Sent> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.#attempt(operation, letter);
      } catch (error) {
        if (!(error instanceof Overtaken) || attempt === ATTEMPTS) throw error;
      }
    }
  }

  async #attempt(operation: xdr.Operation, letter?: Letter): Promise<Sent> {
    let transaction = await this.transaction([operation]);
    let simulation = await this.#simulate(transaction);

    if (letter) {
      const until = simulation.latestLedger + VALID_LEDGERS;
      const signature = async () => ({ signatureScVal: await letter.approval() });
      const auth = await Promise.all(
        (simulation.result?.auth ?? []).map((entry) =>
          authorizeEntry(entry, signature, until, this.passphrase),
        ),
      );
      letter.report?.("sealed");
      const [call] = transaction.operations;
      if (call.type !== "invokeHostFunction") throw new Error("only contract calls need approval");
      transaction = await this.transaction([Operation.invokeHostFunction({ func: call.func, auth })]);
      // This time Stellar runs the account's own check.
      simulation = await this.#simulate(transaction);
      letter.report?.("checked");
    } else if (simulation.result?.auth.some(({ credentials }) => credentials.type !== OUR_OWN)) {
      throw new NotOurs("someone else has to sign this");
    }

    return this.#finish(transaction, simulation);
  }

  /** Fills in the costs that a simulation found, signs, and sends. */
  #finish(transaction: Transaction, simulation: rpc.Api.SimulateTransactionSuccessResponse) {
    const ready = rpc.assembleTransaction(transaction, simulation).build();
    ready.sign(this.payer);
    return this.submit(ready);
  }

  /** Pays rent for contracts and their code, so they stay on the ledger for 90 days. */
  async keepAlive(contracts: string[], wasmHashes: string[]) {
    const keys = [
      ...contracts.map((id) => new Contract(id).getFootprint()),
      ...wasmHashes.map((hash) =>
        xdr.LedgerKey.contractCode(
          new xdr.LedgerKeyContractCode({ hash: Buffer.from(hash, "hex") }),
        ),
      ),
    ];
    const footprint = new SorobanDataBuilder().setReadOnly(keys).build();
    const extend = Operation.extendFootprintTtl({ extendTo: 90 * 17_280 });
    const transaction = await this.transaction([extend], footprint);
    return this.#finish(transaction, await this.#simulate(transaction));
  }

  /** An unsigned transaction with our next number. */
  async transaction(operations: xdr.Operation[], sorobanData?: xdr.SorobanTransactionData) {
    const id = this.payer.publicKey();
    this.#sequence ??= (await patiently(() => this.rpc.getAccount(id))).sequenceNumber();
    const builder = new TransactionBuilder(new Account(id, this.#sequence), {
      fee: "10000",
      networkPassphrase: this.passphrase,
      sorobanData,
    });
    for (const operation of operations) builder.addOperation(operation);
    return builder.setTimeout(60).build();
  }

  /** Sends a signed transaction and waits until it's on the ledger. */
  async submit(transaction: Transaction): Promise<Sent> {
    const { hash, status } = await patiently(() => this.rpc.sendTransaction(transaction));
    for (let look = 0; look < 120; look++) {
      const found = await patiently(() => this.rpc.getTransaction(hash));
      if (found.status !== "NOT_FOUND") {
        this.#sequence = transaction.sequence;
        this.#ledger = found.ledger;
        if (found.status === "FAILED") throw new Overtaken(`transaction ${hash} failed`);
        return { hash, result: found.returnValue && scValToNative(found.returnValue) };
      }
      if (status === "ERROR" || status === "TRY_AGAIN_LATER") {
        this.#sequence = undefined;
        await sleep(2_000);
        throw new Overtaken(`Stellar didn't take transaction ${hash}: ${status}`);
      }
      await sleep(500);
    }
    throw new Error(`transaction ${hash} never arrived`);
  }

  async #simulate(transaction: Transaction) {
    const simulation = await this.#upToDate(() => this.rpc.simulateTransaction(transaction));
    if (rpc.Api.isSimulationError(simulation)) throw refusal(simulation);
    return simulation;
  }

  async #entries(contract: string, keys: xdr.ScVal[]) {
    const { persistent } = xdr.ContractDataDurability;
    const owner = new Address(contract).toScAddress();
    const wanted = keys.map((key) =>
      xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({ contract: owner, key, durability: persistent }),
      ),
    );
    const { entries } = await this.#upToDate(() => this.rpc.getLedgerEntries(...wanted));
    const found = new Map(entries.map(({ key, val }) => [key.toXdr("base64"), val]));
    return wanted.map((key) => {
      const data = found.get(key.toXdr("base64"));
      return data?.type === "contractData" ? data.contractData : undefined;
    });
  }

  /** Asks again if the answer comes from before our own last transaction. */
  async #upToDate<T extends { latestLedger: number }>(ask: () => Promise<T>): Promise<T> {
    for (let tries = 0; ; tries++) {
      const answer = await patiently(ask);
      if (answer.latestLedger >= this.#ledger || tries === 20) return answer;
      await sleep(500);
    }
  }
}

function signatureIn(credentials: xdr.SorobanCredentials): xdr.ScVal | null {
  switch (credentials.type) {
    case "sorobanCredentialsAddress":
      return credentials.address.signature;
    case "sorobanCredentialsAddressV2":
      return credentials.addressV2.signature;
    default:
      return null;
  }
}

function refusal({ error, events }: rpc.Api.SimulateTransactionErrorResponse): Refused {
  const topics = events.flatMap(({ event }) => event.body.v0.topics);
  const codes = topics.flatMap((topic) =>
    topic.type === "scvError" && topic.error.type === "sceContract"
      ? [topic.error.contractCode]
      : [],
  );
  return new Refused(error, codes);
}

/** Public servers get busy. Everything we ask of them can safely be asked twice. */
async function patiently<T>(ask: () => Promise<T>): Promise<T> {
  for (let wait = 500; ; wait *= 2) {
    try {
      return await ask();
    } catch (error) {
      const { message = String(error) } = error as Partial<Error>;
      if (wait > 8_000) throw new Error(`Stellar's server: ${message}`, { cause: error });
      await sleep(wait);
    }
  }
}

const sleep = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

// Contract arguments.
export const address = (value: string) => new Address(value).toScVal();
export const i128 = (value: bigint) => nativeToScVal(value, { type: "i128" });
export const u32 = (value: number) => nativeToScVal(value, { type: "u32" });
export const u64 = (value: bigint) => nativeToScVal(value, { type: "u64" });
export const bytes = (value: Uint8Array) => nativeToScVal(value, { type: "bytes" });
export const symbol = (value: string) => xdr.ScVal.scvSymbol(value);
export const u32s = (values: number[]) => nativeToScVal(values, { type: "u32" });

/** One case of a contract enum, with its values. */
export const variant = (name: string, ...values: xdr.ScVal[]) =>
  xdr.ScVal.scvVec([symbol(name), ...values]);

/** A contract struct: a map from field names, in alphabetical order. */
export function record(fields: Record<string, xdr.ScVal>): xdr.ScVal {
  const names = Object.keys(fields).sort();
  return xdr.ScVal.scvMap(
    names.map((name) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(name), val: fields[name] })),
  );
}
