// `npm run deploy`: puts the live version on the network. Keeps its keys in
// .env, which stays out of the repo, and writes what everyone may know to
// deployment.json.

import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { Keypair, Networks, Operation } from "@stellar/stellar-sdk";
import { deploy, type Deployment, sha256 } from "./deploy.ts";
import { lookUpKey } from "./keys.ts";
import { Provider } from "./provider.ts";
import { commitment } from "./seal.ts";
import { Stellar } from "./stellar.ts";

const PRACTICE = "practice.test";
/** The keys Gmail signs with, newest first. See the README to check them. */
const GMAIL = ["20260707", "20251104"];

const payTo = process.argv[2]?.toLowerCase();
if (!payTo?.includes("@")) throw new Error("usage: npm run deploy -- pay@example.com");
if (existsSync(".env")) throw new Error(".env exists already. Move it away to start over.");

const [operator, borrower, admin] = [Keypair.random(), Keypair.random(), Keypair.random()];
const practice = Provider.generate(PRACTICE);
const accountSecret = randomBytes(31);
const stellar = new Stellar("https://soroban-testnet.stellar.org", Networks.TESTNET, operator);
await stellar.rpc.fundAddress(operator.publicKey());

// Without a build of our own, use the code that is on the network already.
const { wasm }: Deployment = JSON.parse(readFileSync("deployment.json", "utf8"));
for (const name of ["account", "auction", "faucet", "mail", "seal"] as const) {
  const path = `target/wasm32v1-none/release/post_${name}.wasm`;
  if (!existsSync(path)) continue;
  const code = readFileSync(path);
  await stellar.send(Operation.uploadContractWasm({ wasm: code }));
  wasm[name] = sha256(code).toString("hex");
}

const keys = [{ domain: PRACTICE, key: practice.key }];
for (const selector of GMAIL) {
  const key = await lookUpKey("gmail.com", selector);
  if (!key) throw new Error(`Gmail doesn't publish ${selector} any more`);
  keys.push({ domain: "gmail.com", key });
}

const deployment = await deploy(stellar, {
  payTo,
  roundSeconds: 300,
  daySeconds: 20,
  keyDelay: 24 * 60 * 60,
  admin: admin.publicKey(),
  secretCommitment: commitment(accountSecret),
  keys,
  borrower,
  wasm,
});
await stellar.keepAlive(Object.values(deployment.contracts), Object.values(wasm));

writeFileSync("deployment.json", `${JSON.stringify(deployment, null, 2)}\n`);
writeFileSync(
  ".env",
  [
    "# Pays network fees and passes emails on. Can't move anyone's money.",
    `OPERATOR_SECRET=${operator.secret()}`,
    "# The test borrower.",
    `BORROWER_SECRET=${borrower.secret()}`,
    "# Tells which account belongs to an email address. Whoever has it can look",
    "# everyone up, and without it nobody can be paid by email any more.",
    `ACCOUNT_SECRET=${accountSecret.toString("hex")}`,
    "# Real email, either at our own domain or through a Gmail account. See the README.",
    "# RESEND_API_KEY=",
    "# RESEND_WEBHOOK_SECRET=",
    "# MAIL_PASSWORD=",
    "# Signs mail for the practice inbox.",
    `PRACTICE_KEY=${practice.export()}`,
    "# Manages the list of provider keys. The server doesn't need it: move it",
    "# somewhere safe.",
    `ADMIN_SECRET=${admin.secret()}`,
    "",
  ].join("\n"),
  { mode: 0o600 },
);
console.log("Written: deployment.json and .env");
