import assert from "node:assert/strict";
import { test } from "node:test";
import { dollars, duration } from "../server/messages.ts";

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
