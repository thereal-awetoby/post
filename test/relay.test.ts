import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair, xdr } from "@stellar/stellar-sdk";
import type { Deployment } from "../server/deploy.ts";
import type { Reader } from "../server/letter.ts";
import { Provider } from "../server/provider.ts";
import { Relay } from "../server/relay.ts";
import type { Rounds } from "../server/rounds.ts";
import { Refused, type Stellar } from "../server/stellar.ts";
import { Store } from "../server/store.ts";

const provider = Provider.generate("mail.test");
const deployment = {
  payTo: "pay@post.test",
  contracts: { mail: "mail", auction: "auction", faucet: "faucet", usd: "usd" },
};
const [ADA, TUNDE] = [Keypair.random().publicKey(), Keypair.random().publicKey()];

/** A relay whose contracts answer as told. Records the calls it makes. */
function relay(answers: Record<string, unknown>) {
  const calls: string[] = [];
  const answer = (name: string) => {
    const value = answers[name];
    if (typeof value === "number") throw new Refused("", [value]);
    return value;
  };
  const stellar = {
    exists: async () => answers.exists !== false,
    read: async (_: string, name: string) => answer(name),
    call: async (_: string, name: string) => {
      calls.push(name);
      return { hash: "abc", result: answer(name) };
    },
  };
  const letter = { approval: async () => "letter" };
  const read = async () => ({ ...letter, order: answer("read") });
  const reader = { read, codeOf: () => "c0de" };
  const rounds = { closesIn: () => 60, refresh: async () => {}, positions: () => [] };
  const subject = new Relay(
    stellar as unknown as Stellar,
    deployment as unknown as Deployment,
    async () => provider.key,
    reader as unknown as Reader,
    new Store(),
    rounds as unknown as Rounds,
  );
  return {
    calls,
    handle: async (raw: Buffer) => (await subject.handle(raw)).messages,
    refusalOf: () => subject.refusalOf(xdr.ScVal.scvVoid()),
    look: (account: string) => subject.look(account),
  };
}

const order = (...action: unknown[]) => ({ name: Buffer.alloc(32), account: ADA, action });
const write = (subject: string) => provider.write("ada@mail.test", "pay@post.test", subject);

test("tells owners their account's code, and nobody else", async () => {
  const [answer] = await relay({ read: order("Balance"), balance: 0n }).handle(write("Balance"));
  assert.deepEqual([answer.to, answer.code], ["ada@mail.test", "c0de"]);
});

test("doesn't answer mail that may not be from who it says", async () => {
  const { handle, calls } = relay({ read: order("Balance"), balance: 0n });
  const genuine = write("Balance").toString();
  assert.equal((await handle(Buffer.from(genuine))).length, 1);
  assert.deepEqual(await handle(Buffer.from(genuine.replace("Balance", "Cancel"))), []);
  assert.deepEqual(await handle(Buffer.from("From: ada@mail.test\r\n\r\n")), []);
  const forged = Provider.generate("mail.test").write("ada@mail.test", "pay@post.test", "Balance");
  assert.deepEqual(await handle(forged), []);
  assert.deepEqual(calls, []);
});

test("doesn't answer automatic mail", async () => {
  const { handle } = relay({ read: order("Balance"), balance: 0n });
  for (const header of ["Auto-Submitted: auto-replied", "Precedence: bulk", "List-Id: <x>"]) {
    assert.deepEqual(await handle(Buffer.from(`${header}\r\n${write("Balance")}`)), []);
  }
  const typed = Buffer.from(`Auto-Submitted: no\r\n${write("Balance")}`);
  assert.equal((await handle(typed)).length, 1);
});

test("doesn't answer mail that was written to someone else", async () => {
  const { handle } = relay({ read: order("Balance"), balance: 0n });
  const write = (to: string) => provider.write("ada@mail.test", to, "Balance");
  assert.deepEqual(await handle(write("tunde@mail.test")), []);
  assert.equal((await handle(write("Post <Pay@Post.test>"))).length, 1);
});

test("asks the sender, and nobody else, to confirm a first payment", async () => {
  const { handle, calls } = relay({
    read: order("Send", TUNDE, 50_000_000n),
    balance: 100_000_000n,
    transfer: 123,
    has_paid: false,
  });
  const messages = await handle(write("Send 5 USDC to tunde@mail.test"));
  assert.deepEqual(calls, ["transfer", "hold"]);
  assert.deepEqual(messages.map(({ to }) => to), ["ada@mail.test"]);
  assert.match(messages[0].actions[0].subject, /^Confirm [0-9a-z]{16}$/);
});

test("tells both sides about a payment", async () => {
  const { handle } = relay({ read: order("Send", TUNDE, 50_000_000n), balance: 100_000_000n });
  const messages = await handle(write("Send 5 USDC to tunde@mail.test"));
  assert.deepEqual(
    messages.map(({ to, subject }) => [to, subject]),
    [
      ["ada@mail.test", "Sent 5.00 USDC to tunde@mail.test"],
      ["tunde@mail.test", "ada@mail.test sent you 5.00 USDC"],
    ],
  );
});

test("doesn't bother Stellar with a payment that can't work", async () => {
  const { handle, calls } = relay({ read: order("Send", TUNDE, 50_000_000n), balance: 1n });
  const [answer] = await handle(write("Send 5 USDC to tunde@mail.test"));
  assert.match(answer.subject, /^You only have/);
  assert.match(answer.text.join(" "), /available/);
  assert.equal(answer.actions[0].subject, "Balance");
  assert.deepEqual(calls, []);
});

test("explains a refusal, but stays quiet about an email it saw before", async () => {
  const [answer] = await relay({ read: 120 }).handle(write("Hello"));
  assert.equal(answer.subject, "I couldn't read that");
  assert.deepEqual(await relay({ read: 111 }).handle(write("Balance")), []);
});

test("explains why a borrowing email cannot be used", async () => {
  const [answer] = await relay({ read: 120 }).handle(
    write("Borrow 100 USDC for 30 days at 2.7%"),
  );
  assert.equal(answer.subject, "Borrowing is not available through Post email yet");
  assert.match(answer.text.join(" "), /Balance, Send, Lend, Cancel and Confirm/);
  assert.deepEqual(
    answer.actions.map(({ subject }) => subject),
    ["Balance", "Lend 100 USDC for 30 days at 3%"],
  );
});

test("doesn't look at accounts that aren't ours", async () => {
  assert.equal(await relay({}).look(ADA), null);
});

test("offers the line that someone probably meant", async () => {
  const lines = {
    "Send 5 USDC tunde16@mail.test": "Send 5 USDC to tunde16@mail.test",
    "Re: Send 5 USDC to tunde@mail.test.": "Send 5 USDC to tunde@mail.test",
    "pay tunde16@mail.test $1,250.50 please": "Send 1250.50 USDC to tunde16@mail.test",
    "Lend 100 for 90 days": "Lend 100 USDC for 90 days at 3%",
    "lend 100 usdc 30 days 4.5%": "Lend 100 USDC for 30 days at 4.5%",
    "What's my balance?": "Balance",
    "Re: Confirm 0123456789abcdef": "Confirm 0123456789abcdef",
  };
  for (const [line, meant] of Object.entries(lines)) {
    const [answer] = await relay({ read: 120 }).handle(write(line));
    assert.equal(answer.subject, "Did you mean this?");
    assert.equal(answer.actions[0].subject, meant);
  }
  // It doesn't guess about money.
  for (const line of ["Send 5,50 to tunde@mail.test", "Send 5 or 6 USDC to tunde@mail.test"]) {
    const [answer] = await relay({ read: 120 }).handle(write(line));
    assert.equal(answer.subject, "I couldn't read that");
  }
});

test("opens an account with the first email, whatever it asks for", async () => {
  const start = { balance: 2_000_000_000n, exists: false };
  const first = relay({ ...start, read: order("Send", TUNDE, 50_000_000n) });
  const messages = await first.handle(write("Send 5 USDC to tunde@mail.test"));
  assert.deepEqual(first.calls, ["open", "transfer"]);
  assert.deepEqual(messages.map(({ subject }) => subject), [
    "Your account is open",
    "Sent 5.00 USDC to tunde@mail.test",
    "ada@mail.test sent you 5.00 USDC",
  ]);
  const asks = await relay({ ...start, read: order("Balance") }).handle(write("Balance"));
  assert.deepEqual(asks.map(({ subject }) => subject), ["Your account is open"]);
});

test("passes on what the contract says about a letter", async () => {
  assert.equal(await relay({ read: 111 }).refusalOf(), 111);
  assert.equal(await relay({ read: order("Balance") }).refusalOf(), null);
});
