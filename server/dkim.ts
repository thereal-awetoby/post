// Turns a raw email into what the contract checks: the exact header block the
// mail provider signed, and the signature over it (RFC 6376, relaxed headers).

export interface SignedBlock {
  block: Buffer;
  signature: Buffer;
  domain: string;
  selector: string;
}

interface Header {
  name: string;
  value: string;
}

/** Returns null if the sender's own provider didn't sign the message. */
export function signedBlock(raw: Buffer): SignedBlock | null {
  const headers = readHeaders(raw);
  const from = headers.filter((h) => h.name === "from");
  if (from.length !== 1) return null;
  const sender = /@([a-z0-9.-]+)>?$/i.exec(relaxed(from[0].value))?.[1].toLowerCase();

  for (const header of headers) {
    if (header.name !== "dkim-signature") continue;
    const tags = readTags(header.value);
    if (tags.get("d")?.toLowerCase() !== sender) continue;
    const signed = tags.get("h")?.toLowerCase().split(":").map((name) => name.trim());
    const [signature, selector] = [tags.get("b"), tags.get("s")];
    if (!sender || !signed || !signature || !selector) continue;

    // Repeated names are taken from the bottom of the message up.
    const left = headers.filter((h) => h !== header);
    const lines: string[] = [];
    for (const name of signed) {
      const at = left.findLastIndex((h) => h.name === name);
      if (at >= 0) lines.push(line(left.splice(at, 1)[0]));
    }
    const unsigned = header.value.replace(/((?:^|;)\s*b\s*=)[^;]*/, "$1");
    lines.push(line({ name: header.name, value: unsigned }));

    return {
      block: Buffer.from(lines.join("\r\n"), "latin1"),
      signature: Buffer.from(signature.replace(/\s+/g, ""), "base64"),
      domain: sender,
      selector,
    };
  }
  return null;
}

// latin1 keeps every byte as it was.
export function readHeaders(raw: Buffer): Header[] {
  const text = raw.toString("latin1").replace(/\r?\n/g, "\r\n");
  const end = text.indexOf("\r\n\r\n");
  const unfolded = (end < 0 ? text : text.slice(0, end)).replace(/\r\n(?=[ \t])/g, "");
  return unfolded.split("\r\n").flatMap((row) => {
    const colon = row.indexOf(":");
    if (colon < 1) return [];
    return [{ name: row.slice(0, colon).trim().toLowerCase(), value: row.slice(colon + 1) }];
  });
}

function readTags(value: string): Map<string, string> {
  const pairs = value.split(";").map((part) => part.split(/=(.*)/s));
  return new Map(pairs.map(([name, content = ""]) => [name.trim(), content.trim()]));
}

const relaxed = (value: string) => value.replace(/[ \t]+/g, " ").replace(/^ | $/g, "");
const line = (header: Header) => `${header.name}:${relaxed(header.value)}`;
