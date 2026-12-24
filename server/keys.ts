// Finds a mail provider's public key, which it publishes in its DNS records.

import { createPublicKey } from "node:crypto";
import { modulus } from "./provider.ts";

export type LookUpKey = (domain: string, selector: string) => Promise<Buffer | null>;

/** Asks Google's DNS over HTTPS, which works from any host. */
export const lookUpKey: LookUpKey = async (domain, selector) => {
  const name = encodeURIComponent(`${selector}._domainkey.${domain}`);
  const response = await fetch(`https://dns.google/resolve?name=${name}&type=TXT`);
  const { Answer: records = [] } = (await response.json()) as { Answer?: { data: string }[] };
  for (const { data } of records) {
    // Long records arrive in pieces: "first" "second".
    const encoded = /(?:^|;)\s*p=([A-Za-z0-9+/=]+)/.exec(data.replaceAll(/"\s*"|"/g, ""))?.[1];
    if (!encoded) continue;
    try {
      const key = Buffer.from(encoded, "base64");
      return modulus(createPublicKey({ key, format: "der", type: "spki" }));
    } catch {
      // Not a key we can use. There may be another record.
    }
  }
  return null;
};
