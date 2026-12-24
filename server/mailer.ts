// Real email, in and out, through Resend.

import { createHmac, timingSafeEqual } from "node:crypto";
import type { Message } from "./messages.ts";

const API = "https://api.resend.com";
const EXPLORER = "https://stellar.expert/explorer/testnet/tx/";
/** Seconds a webhook call may be old, so that a recorded one can't be replayed. */
const TOLERANCE = 300;

export class Mailer {
  readonly #apiKey: string;
  readonly #webhookSecret: Buffer;
  /** Our own address. */
  readonly #from: string;

  constructor(apiKey: string, webhookSecret: string, from: string) {
    this.#apiKey = apiKey;
    this.#webhookSecret = Buffer.from(webhookSecret.replace(/^whsec_/, ""), "base64");
    this.#from = from;
  }

  async send(message: Message) {
    const { text, html } = render(message, this.#from);
    const body = {
      from: this.#from,
      to: message.to,
      subject: message.subject,
      text,
      html,
      // Asks other people's auto-replies to leave this alone (RFC 3834).
      headers: { "Auto-Submitted": "auto-generated" },
    };
    const response = await this.#fetch("/emails", { method: "POST", body: JSON.stringify(body) });
    if (!response.ok) throw new Error(`Resend: ${response.status} ${await response.text()}`);
  }

  /** The original of an email we were told about, byte for byte. */
  async fetchRaw(id: string): Promise<Buffer> {
    const response = await this.#fetch(`/emails/receiving/${encodeURIComponent(id)}`);
    if (!response.ok) throw new Error(`Resend: ${response.status} ${await response.text()}`);
    const { raw } = (await response.json()) as { raw?: { download_url: string } };
    if (!raw) throw new Error(`Resend has no original for ${id}`);
    const file = await fetch(raw.download_url);
    if (!file.ok) throw new Error(`Resend: ${file.status} for the original of ${id}`);
    return Buffer.from(await file.arrayBuffer());
  }

  /** Whether a webhook call really comes from Resend. */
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

  #fetch(path: string, init: RequestInit = {}) {
    const headers = {
      authorization: `Bearer ${this.#apiKey}`,
      "content-type": "application/json",
    };
    return fetch(API + path, { ...init, headers });
  }
}

/** An email as text and as simple HTML. Its actions become ready-made emails. */
export function render({ text, actions, hash }: Message, payTo: string) {
  const links = actions.map(({ label, subject }) => ({
    label,
    url: `mailto:${payTo}?subject=${encodeURIComponent(subject)}`,
  }));
  if (hash) links.push({ label: "See it on Stellar", url: EXPLORER + hash });
  const button = "display:inline-block;padding:10px 16px;border:1px solid #000;color:#000";
  return {
    text: [...text, ...links.map(({ label, url }) => `${label}: ${url}`)].join("\n\n"),
    html: [
      ...text.map((line) => `<p>${escape(line)}</p>`),
      ...links.map(({ label, url }) => `<p><a style="${button}" href="${escape(url)}">${label}</a></p>`),
    ].join("\n"),
  };
}

const escape = (text: string) =>
  text.replace(/[&<>"]/g, (character) => `&#${character.charCodeAt(0)};`);
