// The lending round as a dial. Lenders accept a rate or more, borrowers a rate
// or less, and the hand shows the one rate everyone would get. The thin ring
// around it is the time left.

import { $, button, percent, tag } from "./dom.js";

const SCALES = [600, 900, 1500, 3000, 6000, 12_000];
const SHOWN = 3;
const MIDDLE = 200;
/** The scale runs three quarters of the way round, from the bottom left. */
const [START, SWEEP] = [135, 270];
const RING = { time: 192, scale: 176, bids: 158, step: 12, inside: 104 };
const EDGE = 2 * Math.PI * RING.time;

let chosen = null;
let latest = null;

/** `left` is what part of the round's time is left. */
export function showTime(left) {
  $("round").querySelector(".time")?.setAttribute("stroke-dashoffset", EDGE * (1 - left));
}

export function showRound(overview, account) {
  latest = [overview, account];
  const { terms, house } = overview;
  const busy = terms.find(({ lends, borrows }) => lends.length + borrows.length);
  const term = terms.find(({ days }) => days === chosen) ?? busy ?? terms[0];
  const { lends, borrows, rate, lastRate } = term;

  const highest = Math.max(0, ...[...lends, ...borrows].map((bid) => bid.rate));
  const top = SCALES.find((scale) => scale >= highest * 1.1) ?? SCALES.at(-1);
  const own = (bid) => (bid.who === account?.account ? 0 : 1);
  const side = (bids, kind) =>
    [...bids].sort((a, b) => own(a) - own(b)).slice(0, SHOWN).map((bid) => ({ ...bid, kind }));
  const shown = [...side(lends, "lend"), ...side(borrows, "borrow")];
  const hidden = lends.length + borrows.length - shown.length;

  const time = $("round").querySelector(".time")?.getAttribute("stroke-dashoffset") ?? 0;
  const name = ({ who, kind }) =>
    who === account?.account ? "You" : who === house ? "Our test borrower" : `Another ${kind}er`;
  const wants = ({ amount, rate, kind }) =>
    `${amount} at ${percent(rate)} or ${kind === "lend" ? "more" : "less"}`;
  $("round").innerHTML = dial(shown, top, rate, lastRate, time);
  $("round").append(
    tag("ul", [
      ...shown.map((bid) => tag("li", [tag("b", name(bid)), wants(bid)], bid.kind)),
      ...(hidden > 0 ? [tag("li", tag("b", `And ${hidden} more`))] : []),
    ], "bids"),
    tag("div", terms.map(({ days }) => choice(days, days === term.days)), "terms"),
    tag("p", explain(lends, borrows, rate)),
  );
}

function choice(days, pressed) {
  const element = button(`${days} days`, () => {
    chosen = days;
    showRound(...latest);
  });
  element.setAttribute("aria-pressed", pressed);
  return element;
}

function explain(lends, borrows, rate) {
  const rule = "When the round closes, everyone in it gets the same rate.";
  if (rate !== null) return rule;
  if (lends.length && borrows.length) return `The two sides are too far apart so far. ${rule}`;
  if (lends.length) return `Waiting for a borrower. ${rule}`;
  return (
    "Nobody is in this round yet. Lenders name the lowest rate they accept, borrowers the " +
    `highest they would pay. ${rule}`
  );
}

function dial(bids, top, rate, lastRate, time) {
  const main = rate ?? lastRate;
  const caption = rate !== null ? "if it closed now" : lastRate !== null ? "last rate" : "no rate yet";
  const ticks = Array.from({ length: 31 }, (_, index) => {
    const [x1, y1] = point(index / 30, RING.scale);
    const [x2, y2] = point(index / 30, RING.scale - (index % 10 ? 5 : 11));
    return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" />`;
  });
  const arcs = bids.map(({ rate, kind }, index) => {
    const ends = kind === "lend" ? [rate / top, 1] : [0, rate / top];
    return `<path class="${kind}" d="${arc(RING.bids - index * RING.step, ...ends)}" />`;
  });
  const [handX, handY] = point((rate ?? 0) / top, RING.scale);
  const [tailX, tailY] = point((rate ?? 0) / top, RING.inside - 8);
  const hand = `
    <line class="hand" x1="${tailX}" y1="${tailY}" x2="${handX}" y2="${handY}" />
    <circle class="node" cx="${handX}" cy="${handY}" r="4.5" />`;
  return `
    <svg class="dial" viewBox="0 0 400 400" role="img" aria-label="${
      main === null ? "No rate yet" : `${percent(main)}, ${caption}`
    }">
      <circle cx="200" cy="200" r="${RING.time}" />
      <circle class="time" cx="200" cy="200" r="${RING.time}" transform="rotate(-90 200 200)"
        stroke-dasharray="${EDGE}" stroke-dashoffset="${time}" />
      <path d="${arc(RING.scale, 0, 1)}" />
      ${ticks.join("")}
      ${arcs.join("")}
      ${rate === null ? "" : hand}
      <text class="rate" x="200" y="214">${main === null ? "–" : percent(main)}</text>
      <text x="200" y="242">${caption}</text>
      <text x="96" y="338">0%</text>
      <text x="304" y="338">${top / 100}%</text>
    </svg>`;
}

/** Where a part of the scale is, on a ring this wide. */
function point(part, radius) {
  const angle = ((START + SWEEP * part) * Math.PI) / 180;
  return [MIDDLE + Math.cos(angle) * radius, MIDDLE + Math.sin(angle) * radius].map((place) =>
    Number(place.toFixed(2)),
  );
}

function arc(radius, from, to) {
  const long = SWEEP * (to - from) > 180 ? 1 : 0;
  return `M ${point(from, radius)} A ${radius} ${radius} 0 ${long} 1 ${point(to, radius)}`;
}
