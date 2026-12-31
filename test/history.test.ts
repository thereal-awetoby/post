import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Deployment } from "../server/deploy.ts";
import { History } from "../server/history.ts";
import type { Rounds } from "../server/rounds.ts";
import type { Report, Stellar } from "../server/stellar.ts";

const USD = 10_000_000n;
const [ADA, TUNDE, AUCTION, BANK] = ["CADA", "CTUNDE", "CAUCTION", "GBANK"];
const deployment = { contracts: { usd: "usd", mail: "mail", auction: AUCTION } };
const names: Record<string, string> = { [TUNDE]: "tunde@mail.test", [ADA]: "ada@mail.test" };
const nameOf = (account: string) => names[account] ?? account;

/** A ledger with these reports. Transactions are named after the function they call. */
function ledger(...events: [hash: string, topics: unknown[], value: unknown][]) {
  const reports = events.map(([hash, topics, value], index): Report => {
    return { id: `000${index}`, time: Date.now() - 60_000 + index, hash, topics, value };
  });
  const calls: Record<string, unknown[]> = {
    lend: [ADA, 30, 100n * USD, 300],
    cancel: [ADA],
    pay_out: [30, 7n, [0], [0]],
  };
  const reads: (string | undefined)[] = [];
  const stellar = {
    reports: async (_: string[], cursor?: string) => {
      reads.push(cursor);
      return { reports: reports.slice(Number(cursor ?? 0)), cursor: String(reports.length) };
    },
    callIn: async (hash: string) => (calls[hash] ? { name: hash, args: calls[hash] } : null),
  };
  return { stellar: stellar as unknown as Stellar, reads, reports };
}

function history(stellar: Stellar, lend = {}, path?: string) {
  const offer = { who: ADA, amount: 100n * USD, min_rate: 300, filled: 0n, paid: 0n, ...lend };
  const rounds = { book: async () => ({ lends: [offer], rate: 412 }) };
  return new History(
    stellar,
    deployment as unknown as Deployment,
    rounds as unknown as Rounds,
    path,
  );
}

const opened = ["open", ["mint", ADA], 200n * USD] as [string, unknown[], unknown];
const paid = ["pay", ["transfer", ADA, TUNDE], 5n * USD] as [string, unknown[], unknown];
const held = ["hold", ["held", ADA], { to: TUNDE, amount: 5n * USD }] as [string, unknown[], unknown];
const offered = ["lend", ["transfer", ADA, AUCTION], 100n * USD] as [string, unknown[], unknown];

test("tells both sides of a payment about it, the newest first", async () => {
  const subject = history(ledger(opened, paid).stellar);
  await subject.read();
  const subjects = (account: string) => subject.of(account, nameOf).map(({ subject }) => subject);
  assert.deepEqual(subjects(ADA), [
    "Sent 5.00 USDC to tunde@mail.test",
    "You got 200.00 test dollars",
  ]);
  assert.deepEqual(subjects(TUNDE), ["ada@mail.test sent you 5.00 USDC"]);
  assert.deepEqual(subjects(AUCTION), []);
});

test("names nobody to those who only know the account", async () => {
  const subject = history(ledger(paid).stellar);
  await subject.read();
  assert.equal(subject.of(ADA)[0].subject, "Sent 5.00 USDC to CTUNDE");
});

test("knows which transaction has the email that asked for something", async () => {
  const about = async (...events: Parameters<typeof ledger>) => {
    const subject = history(ledger(...events).stellar);
    await subject.read();
    return [ADA, TUNDE].map((account) => subject.of(account, nameOf)[0]?.about);
  };
  const [from, subject] = ["ada@mail.test", "Send 5 USDC to tunde@mail.test"];
  assert.deepEqual(await about(paid), [{ from, subject, letter: "pay" }, undefined]);
  assert.deepEqual(await about(held), [{ from, subject, letter: "hold" }, undefined]);
  // The confirm email made this payment, but the first one said what to pay.
  assert.deepEqual(await about(held, paid), [{ from, subject, letter: "hold" }, undefined]);
  const [lent] = await about(offered);
  assert.deepEqual(lent, { from, subject: "Lend 100 USDC for 30 days at 3%", letter: "lend" });
  assert.deepEqual(await about(opened), [undefined, undefined]);
});

test("shows a payment that waits for its confirm email until it is made", async () => {
  const waiting = history(ledger(opened, held).stellar);
  await waiting.read();
  const [line] = waiting.of(ADA, nameOf);
  assert.equal(line.subject, "Confirm 5.00 USDC to tunde@mail.test");
  assert.equal(line.hash, undefined);
  assert.deepEqual(waiting.of(TUNDE), []);

  const done = history(ledger(opened, held, paid).stellar);
  await done.read();
  assert.equal(done.of(ADA).length, 2);
});

test("knows what became of an offer to lend", async () => {
  const back = (amount: bigint, hash = "pay_out") =>
    [hash, ["transfer", AUCTION, ADA], amount] as [string, unknown[], unknown];
  const last = async (event: ReturnType<typeof back>, lend?: object) => {
    const subject = history(ledger(offered, event).stellar, lend);
    await subject.read();
    const [{ subject: title, text }, offer] = subject.of(ADA);
    assert.deepEqual([offer.subject, ...offer.text], [
      "Offered 100.00 USDC to lend",
      "For 30 days at 3.00% or more.",
    ]);
    return [title, ...text];
  };
  assert.deepEqual(await last(back(100n * USD, "cancel")), [
    "Took back 100.00 USDC",
    "You cancelled your offer.",
  ]);
  assert.deepEqual(await last(back(100n * USD), { paid: 100n * USD }), [
    "100.00 USDC came back",
    "Nobody borrowed it for 30 days at 3.00%.",
  ]);
  // Of 100 dollars, 60 were lent. They come back with 20 cents.
  const lend = { filled: 60n * USD, paid: 1_002_000_000n };
  assert.deepEqual(await last(back(40n * USD), lend), [
    "40.00 USDC came back",
    "Nobody borrowed it for 30 days at 3.00%.",
  ]);
  assert.deepEqual(await last(back(602_000_000n), lend), [
    "60.20 USDC is back in your account",
    "You earned 0.20 USDC in 30 days at 4.12%.",
  ]);
});

test("leaves out the borrowers", async () => {
  const repayment = ["repay", ["transfer", BANK, AUCTION], 5n * USD] as [string, unknown[], unknown];
  const subject = history(ledger(repayment).stellar);
  await subject.read();
  assert.deepEqual(subject.of(BANK), []);
});

test("finds its lines again after a restart, and none of them twice", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "post-")), "history.jsonl");
  const { stellar, reads } = ledger(opened, held, offered, paid);
  const before = history(stellar, {}, path);
  await before.read();
  await before.read();
  assert.deepEqual(reads, [undefined, "4"]);

  const after = history(stellar, {}, path);
  assert.deepEqual(after.of(ADA), before.of(ADA));
  await after.read();
  assert.deepEqual(after.of(ADA), before.of(ADA));
  assert.deepEqual(after.offers(), before.offers());
  assert.equal(after.offers().length, 1);
});

test("gets over a row that was cut off", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "post-")), "history.jsonl");
  await history(ledger(opened).stellar, {}, path).read();
  appendFileSync(path, '\n{"id":"0001","ti');
  const { stellar } = ledger(opened, paid);
  await history(stellar, {}, path).read();
  assert.equal(history(stellar, {}, path).of(ADA).length, 2);
});

test("starts over when Stellar's server fails in the middle", async () => {
  const { stellar, reads } = ledger(opened, offered, paid);
  let fails = 1;
  const { callIn } = stellar;
  stellar.callIn = async (hash) => {
    if (fails--) throw new Error("busy");
    return callIn(hash);
  };
  const subject = history(stellar);
  await assert.rejects(subject.read());
  await subject.read();
  assert.deepEqual(reads, [undefined, undefined]);
  assert.equal(subject.of(ADA).length, 3);
});
