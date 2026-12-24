// Real email, in and out, through a Gmail account of our own. That takes no
// domain, and mail from Gmail to Gmail arrives.

import { ImapFlow } from "imapflow";
import { createTransport, type Transporter } from "nodemailer";
import { render } from "./letterhead.ts";
import type { Message } from "./messages.ts";

const GMAIL = {
  in: { host: "imap.gmail.com", port: 993, secure: true },
  out: { host: "smtp.gmail.com", port: 465, secure: true },
};
/** How long to wait before connecting again, in milliseconds. */
const PAUSE = 5_000;
/** With a wrong password, trying too often would get the account locked. */
const LONG_PAUSE = 600_000;

export class Mailbox {
  readonly #address: string;
  readonly #inbox: ConstructorParameters<typeof ImapFlow>[0];
  readonly #outbox: Transporter;

  /** `password` is an app password, which only opens the mail of this account. */
  constructor(address: string, password: string, servers = GMAIL) {
    const auth = { user: address, pass: password };
    this.#address = address;
    this.#inbox = { ...servers.in, auth, logger: false };
    this.#outbox = createTransport({ ...servers.out, auth });
  }

  async send(message: Message) {
    await this.#outbox.sendMail({
      from: { name: "Post", address: this.#address },
      to: message.to,
      subject: message.subject,
      // Asks other people's auto-replies to leave this alone (RFC 3834).
      headers: { "Auto-Submitted": "auto-generated" },
      ...render(message, this.#address),
    });
  }

  /** Hands over the headers of every new email, for as long as the program runs. */
  async watch(take: (headers: Buffer) => void): Promise<never> {
    for (;;) {
      const error = await this.#watch(take).catch((error) => error);
      console.error("Mail:", error.message);
      const pause = error.authenticationFailed ? LONG_PAUSE : PAUSE;
      await new Promise((resolve) => setTimeout(resolve, pause));
    }
  }

  async #watch(take: (headers: Buffer) => void): Promise<never> {
    const client = new ImapFlow(this.#inbox);
    let news = Promise.withResolvers<void>();
    client.on("exists", () => news.resolve());
    client.on("error", (error) => news.reject(error));
    client.on("close", () => news.reject(new Error("The mail server hung up.")));
    try {
      await client.connect();
      await client.mailboxOpen("INBOX");
      for (;;) {
        news = Promise.withResolvers();
        // It is only awaited further down, and may fail before that.
        news.promise.catch(() => {});
        for (const { uid, headers } of await client.fetchAll({ seen: false }, { headers: true })) {
          // First, because a lost email can be sent again, but not a payment.
          await client.messageFlagsAdd(String(uid), ["\\Seen"], { uid: true });
          if (headers) take(headers);
        }
        client.idle().catch(() => {});
        await news.promise;
      }
    } finally {
      client.close();
    }
  }
}
