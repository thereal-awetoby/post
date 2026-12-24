// The whole story on Stellar's test network, from nothing: `npm run demo`.
//
// It puts its own fresh copy of the contracts on the network, makes up a mail
// provider with two users, and passes their signed emails to the same relay
// that answers real ones. Nothing is simulated except the mailboxes.
//
// The first time, it downloads the program that seals the emails (10 MB).

import { randomBytes } from "node:crypto";
import { Asset, Keypair, Networks, Operation } from "@stellar/stellar-sdk";
import live from "../deployment.json" with { type: "json" };
import { deploy } from "../server/deploy.ts";
import { signedBlock } from "../server/dkim.ts";
import { type Email, OpenReader, type Reader } from "../server/letter.ts";
import type { Message } from "../server/messages.ts";
import { Prover } from "../server/prover.ts";
import { Provider } from "../server/provider.ts";
import { type Answer, Relay } from "../server/relay.ts";
import { Rounds } from "../server/rounds.ts";
import { allCodes, commitment, ownCode, type Sealed, Sealer, toScVal } from "../server/seal.ts";
import { Refused, Stellar } from "../server/stellar.ts";
import { Store } from "../server/store.ts";

const ADA = "ada@mail.test";
const ROUND_SECONDS = 50;
const link = (kind: "tx" | "contract", id: string) =>
  `https://stellar.expert/explorer/testnet/${kind}/${id}`;

const operator = Keypair.random();
const borrower = Keypair.random();
const provider = Provider.generate("mail.test");
const secret = randomBytes(31);
const stellar = new Stellar(live.rpc, Networks.TESTNET, operator);

title("Putting a new copy of the contracts on Stellar's test network (about a minute)");
await stellar.rpc.fundAddress(operator.publicKey());
const deployment = await deploy(stellar, {
  payTo: "pay@post.test",
  roundSeconds: ROUND_SECONDS,
  daySeconds: 1,
  keyDelay: 0,
  admin: operator.publicKey(),
  secretCommitment: commitment(secret),
  keys: [{ domain: provider.domain, key: provider.key }],
  borrower,
  wasm: live.wasm,
});
const { contracts, payTo } = deployment;
for (const [name, id] of Object.entries(contracts)) {
  console.log(`  ${name.padEnd(8)}${link("contract", id)}`);
}

const reader = await findReader();
const store = new Store();
const rounds = new Rounds(new Stellar(live.rpc, Networks.TESTNET, borrower), deployment, store);
const relay = new Relay(stellar, deployment, async () => provider.key, reader, store, rounds);

title("Ada opens an account by sending an email");
await email(ADA, "Balance");

title("She pays Tunde. He's new to her, so she is asked to confirm");
const { messages: [question], sealed } = await email(ADA, "Send 25 USDC to tunde@mail.test");
if (sealed) {
  console.log("\n  All that the ledger got to see of her email:");
  for (const [name, value] of Object.entries(sealed)) {
    const text = JSON.stringify(value).replaceAll('"', "");
    console.log(`      ${name.padEnd(10)}${text.length > 100 ? `${text.length / 2} bytes` : text}`);
  }
}
const confirm = provider.write(ADA, payTo, question.actions[0].subject);
await deliver(ADA, confirm, question.actions[0].subject);

title("Attacks");
const cheque = provider.write(ADA, payTo, "Send 5 USDC to tunde@mail.test");
await refused("using the same email a second time", confirm);
await refused("changing the amount after it was signed", replace(cheque, "Send 5 ", "Send 50 "));
await refused("signing as Ada with another provider's key", forged());
const reply = provider.write(ADA, payTo, "Re: Send 5 USDC to tunde@mail.test");
await refused("replying to a command", reply);
await refused("changing the amount on a sealed letter", cheque, (letter) => {
  if (letter.request[0] === "Send") letter.request[2] *= 10;
});
console.log("\n  Ada taps Unsubscribe on spam that makes her mail app send this:");
await email(ADA, "Send 50 USDC to eve@mail.test");
console.log("  She didn't ask for that and ignores it, so Eve gets nothing.");

title("Ada lends. A loan of 30 days takes 30 seconds here");
// Start early in a round, so the borrower has time to join it.
while (Date.now() / 1000 % ROUND_SECONDS > 5) await sleep(1);
await email(ADA, "Lend 150 USDC for 30 days at 3%");
for (let waiting = true; waiting; await sleep(2)) {
  for (const message of await rounds.tick()) {
    show(message);
    if (message.subject.endsWith("back in your account")) waiting = false;
    if (message.subject.startsWith("Nobody borrowed")) throw new Error("the borrower was too late");
  }
}

title("Where that leaves her");
await email(ADA, "Balance");

const code = reader.codeOf(ADA);
if (code) {
  title("She has paid her own Stellar wallet before");
  const wallet = Keypair.random();
  const hers = new Stellar(live.rpc, Networks.TESTNET, wallet);
  await stellar.rpc.fundAddress(wallet.publicKey());
  const [name, issuer] = (await stellar.read(contracts.usd, "name")).split(":");
  const trust = await hers.transaction([
    Operation.changeTrust({ asset: new Asset(name, issuer) }),
  ]);
  trust.sign(wallet);
  await hers.submit(trust);
  const { messages } = await email(ADA, `Send 1 USDC to ${wallet.publicKey()}`);
  await email(ADA, messages[0].actions[0].subject);

  title("We are gone. With her account's code, she brings the next email to Stellar herself");
  const own = ownCode(code, commitment(secret));
  const sealer = new Sealer(hers, contracts.mail, payTo, await Prover.install(), own);
  const alone = new Relay(hers, deployment, async () => provider.key, sealer, store, rounds);
  const letter = provider.write(ADA, payTo, `Send 20 USDC to ${wallet.publicKey()}`);
  for (const message of (await alone.handle(letter)).messages) show(message);
}
process.exit();

/** Seals emails if that works on this machine. */
async function findReader(): Promise<Reader> {
  try {
    const sealer = new Sealer(stellar, contracts.mail, payTo, await Prover.install(), allCodes(secret));
    // The first proof also downloads the public data that proofs are made with.
    const letter = await sealer.read(toEmail(provider.write(ADA, payTo, "Cancel")), ADA);
    await letter.approval();
    return sealer;
  } catch (error) {
    const [reason] = String((error as Error).message).trim().split("\n").slice(-1);
    console.log(`\n  Can't seal emails here, so they go to the ledger as they are: ${reason}`);
    return new OpenReader(stellar, contracts.mail);
  }
}

function toEmail(raw: Buffer): Email {
  const { block: headers, signature } = signedBlock(raw)!;
  return { headers, key: provider.key, signature };
}

/** Someone sends us an email, and we print the answers. */
function email(from: string, subject: string) {
  return deliver(from, provider.write(from, payTo, subject), subject);
}

async function deliver(from: string, raw: Buffer, subject: string): Promise<Answer> {
  console.log(`\n  ${from} writes: ${subject}`);
  const answer = await relay.handle(raw);
  for (const message of answer.messages) show(message);
  return answer;
}

function show({ to, subject, text, hash }: Message) {
  console.log(`\n    To ${to}: ${subject}`);
  for (const line of text) console.log(`      ${line}`);
  if (hash) console.log(`      ${link("tx", hash)}`);
}

/** Hands an email to the contract past the relay, perhaps with changes to what it became. */
async function refused(what: string, raw: Buffer, change?: (letter: Sealed) => void) {
  try {
    const letter = await reader.read(toEmail(raw), ADA);
    let approval = await letter.approval();
    if (change) {
      if (!letter.sealed) return;
      change(letter.sealed);
      approval = toScVal(letter.sealed);
    }
    await stellar.read(contracts.mail, "read", approval);
    console.log(`  ${what}: NOT REFUSED`);
    process.exitCode = 1;
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    const code = error.codes.at(-1);
    console.log(`  ${what}: ${code ? `refused, error ${code}` : "impossible to prove"}`);
  }
}

function replace(raw: Buffer, from: string, to: string) {
  return Buffer.from(raw.toString("latin1").replace(from, to), "latin1");
}

function forged() {
  return Provider.generate("mail.test").write(ADA, payTo, "Send 5 USDC to tunde@mail.test");
}

function title(text: string) {
  console.log(`\n${text}`);
}

function sleep(seconds: number) {
  return new Promise((resolve) => setTimeout(resolve, seconds * 1000));
}
