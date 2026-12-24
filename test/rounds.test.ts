import assert from "node:assert/strict";
import { test } from "node:test";
import { type Bid, closingRate } from "../server/rounds.ts";

const bids = (list: [rate: number, amount: bigint][]): Bid[] =>
  list.map(([rate, amount]) => ({ who: "", rate, amount }));

// The same rounds as in the contract's own tests, contracts/core/tests/auction.rs.
test("the page works out the rate as the contract does", () => {
  const lends = bids([[300, 50n], [400, 100n], [450, 200n], [700, 500n]]);
  const borrows = bids([[600, 250n], [475, 100n], [350, 400n]]);
  assert.equal(closingRate(lends, borrows), 462);
  assert.equal(closingRate(bids([[400, 100n]]), bids([[500, 150n]])), 500);
  assert.equal(closingRate(bids([[400, 150n]]), bids([[500, 100n]])), 400);
  assert.equal(closingRate(bids([[500, 100n]]), bids([[400, 100n]])), null);
  assert.equal(closingRate([], bids([[400, 100n]])), null);
});
