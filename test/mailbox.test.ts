import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo, Server } from "node:net";
import { test } from "node:test";
// @ts-expect-error: it has no types.
import hoodiecrow from "hoodiecrow-imap";
import { SMTPServer } from "smtp-server";
import { render } from "../server/letterhead.ts";
import { Mailbox } from "../server/mailbox.ts";

const [ADDRESS, PASSWORD] = ["pay@post.test", "app password"];
const LETTER = { to: "ada@mail.test", subject: "Hello", text: ["Hi"], actions: [] };

test("takes every new email once, and sends answers", async (t) => {
  const email = (subject: string) => `Subject: ${subject}\r\n\r\nhello`;
  const inbox = hoodiecrow({
    plugins: ["IDLE"],
    users: { [ADDRESS]: { password: PASSWORD } },
    storage: { INBOX: { messages: [{ raw: email("1") }, { raw: email("2"), flags: ["\\Seen"] }] } },
  });
  const sent: string[] = [];
  const outbox = new SMTPServer({
    disabledCommands: ["STARTTLS"],
    onAuth: ({ username, password }, _, done) =>
      done(password === PASSWORD ? null : new Error("wrong password"), { user: username }),
    onData: (stream, _, done) => {
      stream.on("data", (part) => sent.push(String(part))).on("end", done);
    },
  });
  const start = async (server: Server) => {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { address, port } = server.address() as AddressInfo;
    return { host: address, port, secure: false };
  };
  const servers = { in: await start(inbox.server), out: await start(outbox.server) };
  const mailbox = new Mailbox(ADDRESS, PASSWORD, servers);

  const taken: string[] = [];
  mailbox.watch((headers) => taken.push(headers.toString().trim()));
  await until(() => taken.length === 1);
  inbox.appendMessage("INBOX", [], false, email("3"));
  await until(() => taken.length === 2);
  assert.deepEqual(taken, ["Subject: 1", "Subject: 3"]);

  await mailbox.send(LETTER);
  assert.match(sent.join(""), /^To: ada@mail\.test\r?$/m);
  assert.match(sent.join(""), /^Auto-Submitted: auto-generated\r?$/m);
});

test("actions become emails with the subject filled in", () => {
  const actions = [{ label: "Lend", subject: "Lend 100 USDC for 30 days at 3%" }];
  const { text, html } = render({ ...LETTER, text: ["<b>5 & 6</b>"], actions }, ADDRESS);
  const link = "mailto:pay@post.test?subject=Lend%20100%20USDC%20for%2030%20days%20at%203%25";
  assert.ok(text.includes(link) && html.includes(link));
  assert.ok(!html.includes("<b>"));
});

test("only letters about a transaction are sealed", () => {
  assert.deepEqual(render(LETTER, ADDRESS).attachments, []);
  const { html, attachments } = render({ ...LETTER, hash: "abc123" }, ADDRESS);
  assert.ok(html.includes("/tx/abc123") && html.includes(`cid:${attachments[0].cid}`));
});

async function until(done: () => boolean) {
  while (!done()) await new Promise((resolve) => setTimeout(resolve, 20));
}
