// Runs real emails through the compiled circuit. Only the proofs are left out.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Noir } from "@noir-lang/noir_js";
import { scValToNative, type xdr } from "@stellar/stellar-sdk";
import { signedBlock } from "../server/dkim.ts";
import type { Prover } from "../server/prover.ts";
import { Provider } from "../server/provider.ts";
import {
  allCodes,
  type Codes,
  commitment,
  ownCode,
  sealedIn,
  Sealer,
  toInputs,
  toScVal,
} from "../server/seal.ts";
import { Refused, type Stellar } from "../server/stellar.ts";

const PAY_TO = "pay@post.test";
const WALLET = "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA";
const provider = Provider.generate("mail.test");
const gmail = Provider.generate("gmail.com");

let trusted = true;
let proofs = 0;
const stellar = {
  read: async (_: string, name: string, value: xdr.ScVal) =>
    name === "address_of" ? Buffer.from(scValToNative(value)).toString("hex") : trusted,
};
const prover = { prove: async () => Buffer.from([++proofs]) };
const secret = Buffer.from("a secret");
const sealerWith = (codes: Codes) =>
  new Sealer(stellar as unknown as Stellar, "mail", PAY_TO, prover as unknown as Prover, codes);
const sealer = sealerWith(allCodes(secret));

const write = (subject: string, from = "ada@mail.test", to = PAY_TO) =>
  (/mail\.test>?$/.test(from) ? provider : gmail).write(from, to, subject);

function toEmail(raw: Buffer) {
  const { block: headers, signature, domain } = signedBlock(raw)!;
  return { headers, signature, key: domain === "mail.test" ? provider.key : gmail.key };
}

function read(raw: Buffer) {
  const email = toEmail(raw);
  const from = /^from:(?:.*<)?([^>\r]*)/m.exec(email.headers.toString())![1];
  return sealer.read(email, from);
}

const actionOf = async (subject: string) => (await read(write(subject))).order.action;

async function refusal(raw: Buffer): Promise<number[]> {
  const error = await read(raw).then(() => assert.fail("accepted"), (error) => error);
  assert.ok(error instanceof Refused, String(error));
  return error.codes;
}

test("reads every command", async () => {
  assert.deepEqual(await actionOf("balance"), ["Balance"]);
  assert.deepEqual(await actionOf("CANCEL"), ["Cancel"]);
  assert.deepEqual(await actionOf(`Send 0.5 USDC to ${WALLET}`), ["Send", WALLET, 5_000_000n]);
  assert.deepEqual(await actionOf("Lend 150 usdc for 30 days at 4.25%"), [
    "Lend",
    30,
    1_500_000_000n,
    425,
  ]);
  const [kind, to, amount] = await actionOf("Send 1234567.89 USDC to tunde@mail.test");
  assert.deepEqual([kind, amount], ["Send", 12_345_678_900_000n]);
  assert.match(String(to), /^[0-9a-f]{64}$/);
});

test("finds the same account however an address is written, or who writes it", async () => {
  const names = new Set<string>();
  for (const sender of ["ada.obi@gmail.com", '"Obi, Ada" <A.daobi@gmail.com>']) {
    names.add((await read(write("Balance", sender))).order.account);
  }
  for (const address of ["adaobi@gmail.com", "Ada.Obi+shop@Gmail.com"]) {
    names.add((await actionOf(`Send 5 USDC to ${address}`))[1] as string);
  }
  assert.equal(names.size, 1);
  assert.ok(!names.has((await read(write("Balance", "adaobi@mail.test"))).order.account));
});

test("says what is wrong with an email", async () => {
  assert.deepEqual(await refusal(write("Re: Send 5 USDC to tunde@mail.test")), [120]);
  assert.deepEqual(await refusal(write("Send 5 USDC to tunde@mail.test please")), [120]);
  assert.deepEqual(await refusal(write("Send 5 USDC to tunde")), [105]);
  assert.deepEqual(await refusal(write(`Send 5 USDC to ${WALLET}A`)), [105]);
  assert.deepEqual(await refusal(write(`Send 5 USDC to ${WALLET.replace("CA", "CB")}`)), [105]);
  const toBoth = write("Cancel", "ada@mail.test", `${PAY_TO}, eve@mail.test`);
  assert.deepEqual(await refusal(toBoth), [109]);
  assert.deepEqual(await refusal(write("Cancel", '"A \\" B" <ada@mail.test>')), [101]);
  assert.deepEqual(await refusal(write("Cancel".padEnd(101, "x"))), [120]);
});

test("can't be made to read what nobody signed", async () => {
  const genuine = write("Send 5 USDC to tunde@mail.test").toString("latin1");
  const changed = (from: string | RegExp, to: string) =>
    refusal(Buffer.from(genuine.replace(from, to), "latin1"));
  assert.deepEqual(await changed("Send 5 ", "Send 50 "), []);
  assert.deepEqual(await changed(/t=\d+/, "t=1900000000"), []);
  const twoSenders = "<ada@mail.test> <eve@mail.test>";
  assert.deepEqual(await refusal(write("Cancel", twoSenders)), []);
  const forged = Provider.generate("mail.test").write("ada@mail.test", PAY_TO, "Cancel");
  assert.deepEqual(await refusal(forged), []);

  trusted = false;
  assert.deepEqual(await refusal(write("Cancel")), [107]);
  trusted = true;
});

test("seals with nothing but the owner's code, if we are gone", async () => {
  const withCodeOf = (owner: string) =>
    sealerWith(ownCode(sealer.codeOf(owner), commitment(secret)));
  const ada = "ada@mail.test";
  const email = toEmail(write(`Send 5 USDC to ${WALLET}`));
  const { order } = await sealer.read(email, ada);
  assert.deepEqual((await withCodeOf(ada).read(email, ada)).order, order);
  // Someone else's code leads to an account that isn't Ada's.
  assert.notDeepEqual((await withCodeOf("eve@mail.test").read(email, ada)).order.name, order.name);
  // Only our secret tells which account belongs to another address.
  const toTunde = toEmail(write("Send 5 USDC to tunde@mail.test"));
  await assert.rejects(withCodeOf(ada).read(toTunde, ada), Refused);
});

test("ties a proof to the key that signed, the address it was sent to and our secret", async () => {
  const circuit = new Noir(JSON.parse(readFileSync("circuit/letter.json", "utf8")));
  const email = toEmail(write("Send 5 USDC to tunde@mail.test"));
  const inputs = (key = email.key, payTo = PAY_TO, secret = "ours") =>
    toInputs({ ...email, key }, "ada@mail.test", payTo, allCodes(Buffer.from(secret)));
  const genuine = inputs();
  await circuit.execute(genuine);

  // A forger's letter, with the provider's key on it.
  const forger = Provider.generate("mail.test");
  const forged = { ...toEmail(forger.write("ada@mail.test", PAY_TO, "Cancel")), key: forger.key };
  const honest = toInputs(forged, "ada@mail.test", PAY_TO, allCodes(secret));
  await circuit.execute(honest);
  await assert.rejects(circuit.execute({ ...honest, key: genuine.key }), /constraint/);

  const { pay_to } = inputs(email.key, "pay@elsewhere.test");
  await assert.rejects(circuit.execute({ ...genuine, pay_to }), /not to us/);
  const { secret_commitment } = inputs(email.key, PAY_TO, "theirs");
  await assert.rejects(circuit.execute({ ...genuine, secret_commitment }), /wrong secret/);
});

test("seals a letter once, and leaves the addresses out", async () => {
  proofs = 0;
  const letter = await read(write("Send 5 USDC to tunde@mail.test"));
  assert.equal(proofs, 0);
  const approval = await letter.approval();
  assert.deepEqual(await letter.approval(), approval);
  assert.equal(proofs, 1);

  const { sealed } = letter;
  assert.ok(sealed);
  assert.deepEqual(toScVal(JSON.parse(JSON.stringify(sealed))), approval);
  const { key, proof, ...rest } = sealed;
  const shown = JSON.stringify(rest) + Buffer.from(JSON.stringify(rest), "hex");
  assert.doesNotMatch(shown, /ada|tunde/i);
  assert.equal(rest.domain, "mail.test");
  assert.deepEqual(rest.request[2], 500);
});

test("finds a letter again in the call that it was used for", async () => {
  const subjects = [
    "Send 5 USDC to tunde@mail.test",
    `Send 5 USDC to ${WALLET}`,
    "Lend 100 USDC for 30 days at 3%",
    "Confirm 0123456789abcdef",
    "Cancel",
  ];
  for (const subject of subjects) {
    const letter = await read(write(subject));
    const approval = scValToNative(await letter.approval());
    assert.deepEqual(sealedIn({ name: "transfer", args: ["CADA"], approval }), letter.sealed);
    assert.deepEqual(sealedIn({ name: "hold", args: [approval, Buffer.alloc(32)] }), letter.sealed);
  }
  assert.equal(sealedIn({ name: "transfer", args: ["CADA"] }), null);
  assert.equal(sealedIn({ name: "open", args: [Buffer.alloc(32)] }), null);
});
