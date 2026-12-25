// Real email, in and out, at an address on our own domain. Resend carries it,
// and calls us whenever one arrives.

import { createHmac, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { render } from "./letterhead.ts";
import type { Message } from "./messages.ts";

const API = "https://api.resend.com";
/** Seconds a call may be old, so that a recorded one can't be replayed. */
const TOLERANCE = 300;

export class Resend {
  readonly #apiKey: string;
  readonly #webhookSecret: Buffer;
  readonly #address: string;
  /** The app has the same domain as our address. */
  readonly #site: string;

  constructor(apiKey: string, webhookSecret: string, address: string) {
    this.#apiKey = apiKey;
    this.#webhookSecret = Buffer.from(webhookSecret.replace(/^whsec_/, ""), "base64");
    this.#address = address;
    this.#site = `https://${address.split("@")[1]}`;
  }

  async send(message: Message) {
    const { text, html, attachments } = render(message, this.#address, this.#site);
    const files = attachments.map(async ({ filename, path, cid }) => ({
      filename,
      content: (await readFile(path)).toString("base64"),
      content_id: cid,
    }));
    await this.#call("/emails", {
      from: `Post <${this.#address}>`,
      to: message.to,
      subject: message.subject,
      text,
      html,
      attachments: await Promise.all(files),
      // Asks other people's auto-replies to leave this alone (RFC 3834).
      headers: { "Auto-Submitted": "auto-generated" },
    });
  }

  /** The original of an email we were told about, byte for byte. */
  async original(id: string): Promise<Buffer> {
    const { raw } = await this.#call(`/emails/receiving/${encodeURIComponent(id)}`);
    if (!raw) throw new Error(`Resend has no original for ${id}`);
    const file = await fetch(raw.download_url);
    if (!file.ok) throw new Error(`Resend: ${file.status} for the original of ${id}`);
    return Buffer.from(await file.arrayBuffer());
  }

  /** Whether a call really comes from Resend. */
  isAuthentic(headers: Record<string, string | string[] | undefined>, body: string): boolean {
    const [id, time, signatures] = ["svix-id", "svix-timestamp", "svix-signature"].map((name) =>
      String(headers[name] ?? ""),
    );
    if (!(Math.abs(Date.now() / 1000 - Number(time)) < TOLERANCE)) return false;
    const expected = createHmac("sha256", this.#webhookSecret)
      .update(`${id}.${time}.${body}`)
      .digest();
    return signatures.split(" ").some((entry) => {
      const given = Buffer.from(entry.replace(/^v1,/, ""), "base64");
      return given.length === expected.length && timingSafeEqual(given, expected);
    });
  }

  async #call(path: string, body?: object) {
    const response = await fetch(API + path, {
      method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${this.#apiKey}`, "content-type": "application/json" },
      body: body && JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`Resend: ${response.status} ${await response.text()}`);
    return (await response.json()) as { raw?: { download_url: string } };
  }
}
