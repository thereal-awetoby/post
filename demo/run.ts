// The whole story on Stellar's test network, from nothing: `npm run demo`.
//
// It puts its own fresh copy of the contracts on the network, makes up a mail
// provider with two users, and passes their signed emails to the same relay
// that answers real ones. Nothing is simulated except the mailboxes.

import { Keypair, Networks } from "@stellar/stellar-sdk";
import live from "../deployment.json" with { type: "json" };
import { deploy } from "../server/deploy.ts";
import { signedBlock } from "../server/dkim.ts";
import type { Message } from "../server/messages.ts";
import { Provider } from "../server/provider.ts";
import { Relay } from "../server/relay.ts";
import { Rounds } from "../server/rounds.ts";
import { emailToScVal, Refused, Stellar } from "../server/stellar.ts";
import { Store } from "../server/store.ts";

const ADA = "ada@mail.test";
const ROUND_SECONDS = 50;
const link = (kind: "tx" | "contract", id: string) =>
  `https://stellar.expert/explorer/testnet/${kind}/${id}`;

const operator = Keypair.random();
const borrower = Keypair.random();
const provider = Provider.generate("mail.test");
const stellar = new Stellar(live.rpc, Networks.TESTNET, operator);

title("Putting a new copy of the contracts on Stellar's test network (about a minute)");
await stellar.rpc.fundAddress(operator.publicKey());
const deployment = await deploy(stellar, {
  payTo: "pay@post.test",
  roundSeconds: ROUND_SECONDS,
  daySeconds: 1,
  keyDelay: 0,
  admin: operator.publicKey(),
  keys: [{ domain: provider.domain, key: provider.key }],
  borrower,
  wasm: live.wasm,
});
const { contracts, payTo } = deployment;
for (const [name, id] of Object.entries(contracts)) {
  console.log(`  ${name.padEnd(8)}${link("contract", id)}`);
}

const store = new Store();
const rounds = new Rounds(new Stellar(live.rpc, Networks.TESTNET, borrower), deployment, store);
const relay = new Relay(stellar, deployment, async () => provider.key, store, rounds);

title("Ada opens an account by sending an email");
await email(ADA, "Balance");

title("She pays Tunde. He's new to her, so she is asked to confirm");
const [question] = await email(ADA, "Send 25 USDC to tunde@mail.test");
const confirm = provider.write(ADA, payTo, question.actions[0].subject);
await deliver(ADA, confirm, question.actions[0].subject);

title("Attacks");
await refused("using the same email a second time", confirm);
const cheque = provider.write(ADA, payTo, "Send 5 USDC to tunde@mail.test");
await refused("changing the amount after it was signed", replace(cheque, "Send 5 ", "Send 50 "));
await refused("signing as Ada with another provider's key", forged());
await refused("replying to a command", provider.write(ADA, payTo, "Re: Send 5 USDC to tunde@mail.test"));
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
process.exit();

/** Someone sends us an email, and we print the answers. */
function email(from: string, subject: string) {
  return deliver(from, provider.write(from, payTo, subject), subject);
}

async function deliver(from: string, raw: Buffer, subject: string): Promise<Message[]> {
  console.log(`\n  ${from} writes: ${subject}`);
  const messages = await relay.handle(raw);
  for (const message of messages) show(message);
  return messages;
}

function show({ to, subject, text, hash }: Message) {
  console.log(`\n    To ${to}: ${subject}`);
  for (const line of text) console.log(`      ${line}`);
  if (hash) console.log(`      ${link("tx", hash)}`);
}

/** Hands an email straight to the contract, past our own checks. */
async function refused(what: string, raw: Buffer) {
  const { block: headers, signature } = signedBlock(raw)!;
  const proof = emailToScVal({ headers, key: provider.key, signature });
  try {
    await stellar.read(contracts.mail, "read", proof);
    console.log(`  ${what}: NOT REFUSED`);
    process.exitCode = 1;
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    console.log(`  ${what}: refused by the contract, error ${error.codes[0]}`);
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
