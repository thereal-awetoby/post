import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { Resend } from "../server/resend.ts";

const secret = Buffer.from("a secret for the webhook");
const resend = new Resend("key", `whsec_${secret.toString("base64")}`, "pay@post.test");

function headers(body: string, time = Math.floor(Date.now() / 1000)) {
  const signature = createHmac("sha256", secret).update(`msg_1.${time}.${body}`).digest("base64");
  return {
    "svix-id": "msg_1",
    "svix-timestamp": String(time),
    "svix-signature": `v1,AAAA v1,${signature}`,
  };
}

test("only believes calls that Resend signed", () => {
  assert.ok(resend.isAuthentic(headers("{}"), "{}"));
  assert.ok(!resend.isAuthentic(headers("{}"), '{"changed":true}'));
  assert.ok(!resend.isAuthentic(headers("{}", Date.now() / 1000 - 301), "{}"), "an old one");
  assert.ok(!resend.isAuthentic({}, "{}"));
});

test("fetches originals and sends answers with the seal inside", async (t) => {
  const calls: { url: string; init?: RequestInit }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url === "https://files.test/1") return new Response("Subject: Balance\r\n\r\nhello");
    return Response.json({ id: "1", raw: { download_url: "https://files.test/1" } });
  });
  assert.equal(String(await resend.original("1")), "Subject: Balance\r\n\r\nhello");
  assert.equal(calls[0].url, "https://api.resend.com/emails/receiving/1");

  const letter = { to: "ada@mail.test", subject: "Sent", text: ["Done"], actions: [], hash: "abc" };
  await resend.send(letter);
  const { from, to, html, attachments } = JSON.parse(String(calls.at(-1)?.init?.body));
  assert.deepEqual([from, to], ["Post <pay@post.test>", "ada@mail.test"]);
  assert.ok(html.includes(`cid:${attachments[0].content_id}`) && attachments[0].content.length > 1000);
});

test("links owners to their account, with the key behind the #", async (t) => {
  const bodies: string[] = [];
  t.mock.method(globalThis, "fetch", async (_: string, init?: RequestInit) => {
    bodies.push(String(init?.body));
    return Response.json({ id: "1" });
  });
  const letter = { to: "ada@mail.test", subject: "Open", text: [], actions: [], account: "CADA" };
  await resend.send({ ...letter, key: "k3y" });
  await resend.send({ ...letter, account: undefined });
  assert.ok(JSON.parse(bodies[0]).text.includes("https://post.test/app?account=CADA#key=k3y"));
  assert.ok(!bodies[1].includes("/app"));
});
