// `npm run leave -- <code> <email.eml>`: does what an email asks for without
// our server, for the day it is gone. It takes the account's code and the email
// as it arrived somewhere, with the signature of its sender's provider.

import { readFileSync } from "node:fs";
import { Keypair } from "@stellar/stellar-sdk";
import type { Deployment } from "./deploy.ts";
import { lookUpKey } from "./keys.ts";
import { Prover } from "./prover.ts";
import { Relay } from "./relay.ts";
import { Rounds } from "./rounds.ts";
import { ownCode, Sealer } from "./seal.ts";
import { NotOurs, Stellar } from "./stellar.ts";
import { Store } from "./store.ts";

const [code = "", path] = process.argv.slice(2);
if (!/^[0-9a-f]{64}$/.test(code) || !path) {
  throw new Error("usage: npm run leave -- <your account's code> <email.eml>");
}

const deployment: Deployment = JSON.parse(readFileSync("deployment.json", "utf8"));
const { payTo, contracts } = deployment;
// Anyone may bring a letter to Stellar. This key only pays the fee.
const payer = Keypair.random();
const stellar = new Stellar(deployment.rpc, deployment.passphrase, payer);
await stellar.rpc.fundAddress(payer.publicKey());

const { secret_commitment: known } = await stellar.read(contracts.mail, "config");
const codes = ownCode(code, Buffer.from(known));
const sealer = new Sealer(stellar, contracts.mail, payTo, await Prover.install(), codes);
const store = new Store();
const rounds = new Rounds(stellar, deployment, store);
const relay = new Relay(stellar, deployment, lookUpKey, sealer, store, rounds);

const { messages } = await relay.handle(readFileSync(path)).catch((error) => {
  if (!(error instanceof NotOurs)) throw error;
  throw new Error(
    "The first payment to someone new needs a confirm code, and only our server may give one. " +
      "Once it has been silent for 30 days, this works too.",
  );
});
if (!messages.length) {
  throw new Error(
    `Nothing was done. It has to be an email to ${payTo} with its provider's signature on it, ` +
      "and without our server it can't pay an email address, only a Stellar address.",
  );
}
for (const { subject, text, actions, hash } of messages) {
  console.log([subject, ...text].join("\n"));
  for (const action of actions) console.log(`${action.label}: ${action.subject}`);
  if (hash) console.log(`https://stellar.expert/explorer/testnet/tx/${hash}`);
}
process.exit();
