// A mail provider of our own, for people who want to try this without using
// their real email address. It signs messages the way Gmail does, with a key
// that the mail contract knows. It can only speak for its own addresses.

import {
  createHash,
  createPrivateKey,
  createPublicKey,
  createSign,
  generateKeyPairSync,
  type KeyObject,
  randomBytes,
} from "node:crypto";

const BODY = "Sent from the practice inbox.\r\n";

export class Provider {
  readonly domain: string;
  /** The public key, as the mail contract takes it. */
  readonly key: Buffer;
  readonly #secret: KeyObject;

  constructor(domain: string, secret: KeyObject) {
    this.domain = domain;
    this.#secret = secret;
    this.key = modulus(createPublicKey(secret));
  }

  static generate(domain: string) {
    return new Provider(domain, generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey);
  }

  /** Reads back what `export` returned. */
  static restore(domain: string, secret: string) {
    const key = Buffer.from(secret, "base64");
    return new Provider(domain, createPrivateKey({ key, format: "der", type: "pkcs8" }));
  }

  /** The private key on one line, for a settings file. */
  export() {
    return this.#secret.export({ type: "pkcs8", format: "der" }).toString("base64");
  }

  /** A complete, signed message, as it would arrive at our address. */
  write(from: string, to: string, subject: string, text = BODY): Buffer {
    if (/[\r\n]/.test(from + to + subject)) throw new Error("one line each, please");
    const now = new Date();
    const id = `<${randomBytes(10).toString("hex")}@${this.domain}>`;
    const fields = {
      From: from,
      To: to,
      Subject: subject.replace(/ +/g, " ").trim(),
      "Message-ID": id,
      Date: now.toUTCString().replace("GMT", "+0000"),
    };
    const names = Object.keys(fields).join(":").toLowerCase();
    const bodyHash = createHash("sha256").update(text).digest("base64");
    const tags =
      `v=1; a=rsa-sha256; c=relaxed/relaxed; d=${this.domain}; s=practice; ` +
      `t=${Math.floor(now.getTime() / 1000)}; h=${names}; bh=${bodyHash}; b=`;
    const signed = Object.entries(fields)
      .map(([name, value]) => `${name.toLowerCase()}:${value}\r\n`)
      .join("");
    const signature = createSign("RSA-SHA256")
      .update(`${signed}dkim-signature:${tags}`)
      .sign(this.#secret, "base64");
    const headers = [
      ...Object.entries(fields).map(([name, value]) => `${name}: ${value}`),
      // Folded, as mail programs do with long lines. That doesn't change what it says.
      `DKIM-Signature: ${tags}${signature}`.replace(/; (?=[dh]=|bh=|b=)/g, ";\r\n "),
    ];
    return Buffer.from(`${headers.join("\r\n")}\r\n\r\n${text}`, "latin1");
  }
}

/** The 256 bytes that identify an RSA-2048 public key, or null for another kind. */
export function modulus(key: KeyObject): Buffer {
  const { n, e } = key.export({ format: "jwk" });
  const bytes = Buffer.from(n ?? "", "base64url");
  if (bytes.length !== 256 || e !== "AQAB") throw new Error("not a 2048-bit RSA key");
  return bytes;
}
