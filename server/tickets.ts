// Shows people their own account in the app, without a password or a login. The
// app puts a random ticket into the text of an email that it prepares. Once
// that email arrives, the ticket leads to the account of whoever signed it.
// All it gives access to is a look at what Stellar shows to everyone.

import { signedText } from "./dkim.ts";

const LIFETIME = 3_600_000;
const KEPT = 5_000;

export class Tickets {
  readonly #used = new Map<string, { account: string; time: number }>();

  /** Takes the ticket from an email, if there is one. `account` belongs to its sender. */
  take(raw: Buffer, account: string) {
    // Mail programs may break a line anywhere, with a "=" at the end.
    const text = signedText(raw)?.replaceAll("=\r\n", "") ?? "";
    const ticket = /\bticket-[a-z2-7]{26}\b/.exec(text)?.[0];
    if (!ticket) return;
    this.#used.set(ticket, { account, time: Date.now() });
    const [oldest] = this.#used.keys();
    if (this.#used.size > KEPT) this.#used.delete(oldest);
  }

  accountOf(ticket: string): string | null {
    const used = this.#used.get(ticket);
    return used && Date.now() - used.time < LIFETIME ? used.account : null;
  }
}
