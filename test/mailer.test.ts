import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { Mailer, render } from "../server/mailer.ts";
import { dollars, duration } from "../server/messages.ts";

const secret = Buffer.from("a secret for the webhook");
const mailer = new Mailer("key", `whsec_${secret.toString("base64")}`, "pay@post.test");

function call(body: string, time = Math.floor(Date.now() / 1000)) {
  const signature = createHmac("sha256", secret).update(`msg_1.${time}.${body}`).digest("base64");
  return {
    "svix-id": "msg_1",
    "svix-timestamp": String(time),
    "svix-signature": `v1,AAAA v1,${signature}`,
  };
}

test("only believes calls that Resend signed", () => {
  assert.ok(mailer.isAuthentic(call("{}"), "{}"));
  assert.ok(!mailer.isAuthentic(call("{}"), '{"changed":true}'));
  assert.ok(!mailer.isAuthentic(call("{}", Date.now() / 1000 - 301), "{}"), "an old one");
  assert.ok(!mailer.isAuthentic({}, "{}"));
});

test("actions become emails with the subject filled in", () => {
  const message = {
    to: "ada@mail.test",
    subject: "Your offer",
    text: ["<b>5 & 6</b>"],
    actions: [{ label: "Lend", subject: "Lend 100 USDC for 30 days at 3%" }],
  };
  const { text, html } = render(message, "pay@post.test");
  const link = "mailto:pay@post.test?subject=Lend%20100%20USDC%20for%2030%20days%20at%203%25";
  assert.ok(text.includes(link) && html.includes(link));
  assert.ok(!html.includes("<b>"));
});

test("amounts are rounded down, but never to nothing", () => {
  assert.equal(dollars(12_345_678_999n), "1,234.56");
  assert.equal(dollars(2_000_000_000n), "200.00");
  assert.equal(dollars(12n), "0.0000012");
  assert.equal(dollars(0n), "0.00");
});

test("durations are easy to read", () => {
  assert.deepEqual([0, 59, 600, 7_200, 2_592_000].map(duration), [
    "1 second",
    "59 seconds",
    "10 minutes",
    "2 hours",
    "30 days",
  ]);
});
