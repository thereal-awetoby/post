import assert from "node:assert/strict";
import { createPublicKey, createSign, generateKeyPairSync, verify } from "node:crypto";
import { test } from "node:test";
import { signedBlock } from "../server/dkim.ts";
import { Provider } from "../server/provider.ts";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

const tags =
  "v=1; a=rsa-sha256; c=relaxed/relaxed; d=mail.test; s=2026; t=1798017300; " +
  "h=to:subject:message-id:from:from:to:cc:subject; bh=AAAA; b=";

// What a provider signs, written out by hand.
const block = [
  "to:pay@post.test",
  "subject:Send 5 USDC to tunde@example.com",
  "message-id:<1@mail.test>",
  "from:Ada Obi <ada@mail.test>",
  `dkim-signature:${tags}`,
].join("\r\n");
const signature = createSign("RSA-SHA256").update(block).sign(privateKey, "base64");

// The same message as it travels: folded lines, odd spacing, unsigned extras.
const raw = [
  "Received: from relay.test",
  "\tby mx.test",
  "DKIM-Signature: v=1; d=other.test; s=x; h=from; b=AAAA",
  `DKIM-Signature:  ${tags.replace("; h=", ";\r\n        h=")}${signature.slice(0, 60)}`,
  `         ${signature.slice(60)}`,
  "MIME-Version: 1.0",
  "From:  Ada   Obi\t<ada@mail.test>",
  "Message-ID: <1@mail.test>",
  "Subject: Send 5 USDC",
  " to tunde@example.com ",
  "To: pay@post.test",
  "",
  "body, From: eve@mail.test",
];

for (const newline of ["\r\n", "\n"]) {
  test(`rebuilds the signed block (${JSON.stringify(newline)})`, () => {
    const mail = signedBlock(Buffer.from(raw.join("\r\n").replaceAll("\r\n", newline)));
    assert.equal(mail?.block.toString(), block);
    assert.ok(verify("RSA-SHA256", mail.block, publicKey, mail.signature));
    assert.deepEqual([mail.domain, mail.selector], ["mail.test", "2026"]);
  });
}

test("ignores mail its own provider didn't sign", () => {
  const from = (address: string) =>
    signedBlock(Buffer.from(raw.join("\r\n").replace("<ada@mail.test>", `<${address}>`)));
  assert.equal(from("ada@somewhere.test"), null);
  assert.equal(signedBlock(Buffer.from("From: ada@mail.test\r\n\r\nhi")), null);
});

test("the practice provider signs like a real one", () => {
  const provider = Provider.restore("mail.test", Provider.generate("mail.test").export());
  const mail = signedBlock(provider.write("ada@mail.test", "pay@post.test", "Balance"))!;
  const jwk = { kty: "RSA", n: provider.key.toString("base64url"), e: "AQAB" };
  const key = createPublicKey({ key: jwk, format: "jwk" });
  assert.ok(verify("RSA-SHA256", mail.block, key, mail.signature));
  assert.throws(() => provider.write("ada@mail.test", "pay@post.test", "a\r\nFrom: b@c.d"));
});
