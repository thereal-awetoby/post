import assert from "node:assert/strict";
import { test } from "node:test";

import { Provider } from "../server/provider.ts";
import { Tickets } from "../server/tickets.ts";

const provider = Provider.generate("mail.test");
const TICKET = `ticket-${"a2".repeat(13)}`;
const write = (text: string) => provider.write("ada@mail.test", "pay@post.test", "Balance", text);

test("leads from the ticket in an email to its sender's account", () => {
  const tickets = new Tickets("secret");
  tickets.take(write(`Hello ${TICKET}\r\n`), "ada");
  assert.equal(tickets.accountOf(TICKET), "ada");
  assert.equal(tickets.accountOf(TICKET.replace("a2", "b2")), null);
});

test("finds a ticket that a mail program has wrapped", () => {
  const tickets = new Tickets("secret");
  tickets.take(write(`Hello ${TICKET.slice(0, 20)}=\r\n${TICKET.slice(20)}\r\n`), "ada");
  assert.equal(tickets.accountOf(TICKET), "ada");
});

test("ignores a ticket that wasn't in the text that the provider signed", () => {
  const tickets = new Tickets("secret");
  const changed = write("Hello\r\n").toString("latin1").replace("\r\n\r\nHello", `$& ${TICKET}`);
  tickets.take(Buffer.from(changed, "latin1"), "ada");
  assert.equal(tickets.accountOf(TICKET), null);
});

test("gives every account a key of its own, which fits after a restart", () => {
  const key = new Tickets("secret").keyOf("ada");
  const later = new Tickets("secret");
  assert.ok(later.fits("ada", key));
  assert.ok(!later.fits("tunde", key));
  assert.ok(!later.fits("ada", ""));
  assert.ok(!new Tickets("another").fits("ada", key));
});
