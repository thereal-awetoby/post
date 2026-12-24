// Talks to Stellar: reads contracts, and sends transactions that are approved
// either by the key that pays for them or by a signed email.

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

/** What `Email` looks like in the mail contract. */
export interface Email {
  headers: Buffer;
  key: Buffer;
  signature: Buffer;
}

export interface Sent {
  hash: string;
  // Whatever the contract function returned.
  result: any;
}

/** A contract refused a call. */
export class Refused extends Error {
  /** The error numbers it gave. Each of our contracts has its own range. */
  readonly codes: number[];

  constructor(simulation: rpc.Api.SimulateTransactionErrorResponse) {
    super(simulation.error);
    const topics = simulation.events.flatMap(({ event }) => event.body.v0.topics);
    this.codes = topics.flatMap((topic) =>
      topic.type === "scvError" && topic.error.type === "sceContract"
        ? [topic.error.contractCode]
        : [],
    );
  }
}

/**
 * A transaction that was fine when we checked it, but didn't make it: the
 * network was busy, or something changed in between, such as a round ending.
 * These leave no trace, so it is safe to try again.
 */
class Overtaken extends Error {}
const ATTEMPTS = 3;

/** How long an approval stays valid while the transaction is on its way. */
const VALID_LEDGERS = 60;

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

  /** Calls a contract. `email` approves it for the email account it is about. */
  call(contract: string, name: string, args: xdr.ScVal[], email?: Email): Promise<Sent> {
    return this.send(new Contract(contract).call(name, ...args), email);
  }

  /** Sends one operation. Calls wait for each other, since each needs the next number. */
  send(operation: xdr.Operation, email?: Email): Promise<Sent> {
    const sent = this.#queue.then(() => this.#send(operation, email));
    this.#queue = sent.catch(() => {});
    return sent;
  }

  async #send(operation: xdr.Operation, email?: Email): Promise<Sent> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.#attempt(operation, email);
      } catch (error) {
        if (!(error instanceof Overtaken) || attempt === ATTEMPTS) throw error;
      }
    }
  }

  async #attempt(operation: xdr.Operation, email?: Email): Promise<Sent> {
    let transaction = await this.transaction([operation]);
    let simulation = await this.#simulate(transaction);

    if (email) {
      const until = simulation.latestLedger + VALID_LEDGERS;
      const signature = async () => ({ signatureScVal: emailToScVal(email) });
      const auth = await Promise.all(
        (simulation.result?.auth ?? []).map((entry) =>
          authorizeEntry(entry, signature, until, this.passphrase),
        ),
      );
      const [call] = transaction.operations;
      if (call.type !== "invokeHostFunction") throw new Error("only contract calls need approval");
      transaction = await this.transaction([Operation.invokeHostFunction({ func: call.func, auth })]);
      // This time Stellar runs the account's own check.
      simulation = await this.#simulate(transaction);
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
    if (rpc.Api.isSimulationError(simulation)) throw new Refused(simulation);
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

export function emailToScVal(email: Email): xdr.ScVal {
  return record({
    headers: bytes(email.headers),
    key: bytes(email.key),
    signature: bytes(email.signature),
  });
}

/** A contract struct: a map from field names, in alphabetical order. */
export function record(fields: Record<string, xdr.ScVal>): xdr.ScVal {
  const names = Object.keys(fields).sort();
  return xdr.ScVal.scvMap(
    names.map((name) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(name), val: fields[name] })),
  );
}
