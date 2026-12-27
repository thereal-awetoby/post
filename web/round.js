// The lending round, as a ring in the arch. Its scale is the interest rate:
// lenders accept theirs or more, borrowers pay theirs or less, and the hand
// shows the one rate everyone would get. The thin ring around it is the time
// left, and the sky behind it gets dark as the round comes to an end.

import { $, button, percent, tag } from "./dom.js";

const SCALES = [600, 900, 1500, 3000, 6000, 12_000];
const SHOWN = 3;
const MIDDLE = 300;
/** The scale runs three quarters of the way round, from the bottom left. */
const [START, SWEEP] = [135, 270];
const RING = { time: 296, scale: 268, bids: 250, step: 13 };
const EDGE = 2 * Math.PI * RING.time;
/** The part of a round, at its end, in which it gets dark. */
const EVENING = 0.55;

let chosen = null;
let latest = null;
let time = { seconds: 0, left: 0 };

/** Shows the round for loans of this many days. */
export function chooseTerm(days) {
  chosen = days;
  if (latest) showRound(...latest);
}

export function showTime(seconds, whole) {
  time = { seconds, left: Math.min(1, seconds / whole) };
  $("round").querySelector(".time")?.setAttribute("stroke-dashoffset", EDGE * (1 - time.left));
  const closing = $("round").querySelector(".closing");
  if (closing) closing.textContent = closesIn();
  const dusk = Math.min(1, Math.max(0, (EVENING - time.left) / (EVENING - 0.12)));
  $("round").parentElement.style.setProperty("--dusk", dusk.toFixed(3));
}

function closesIn() {
  const rest = String(time.seconds % 60).padStart(2, "0");
  return `This round closes in ${Math.floor(time.seconds / 60)}:${rest}`;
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

  const mine = ({ who }) => who === account?.account;
  const name = (bid) =>
    mine(bid)
      ? "You"
      : bid.who === house
        ? "Automated test borrower"
        : `Another ${bid.kind}er`;
  const wants = (bid) => {
    const amount = `${bid.amount} USDC`;
    return bid.kind === "lend"
      ? `${amount} offered at ${percent(bid.rate)} or more per year`
      : `${amount} requested at up to ${percent(bid.rate)} per year`;
  };
  $("round").innerHTML = dial(shown, top, rate, lastRate);
  $("round").append(tag("p", closesIn(), "closing"));
  // The app has a place of its own for the offers.
  if ($("offers")) return showOffers(shown, hidden, { mine, name, lends, borrows, rate });
  $("round").append(
    tag("ul", [
      ...shown.map((bid) => tag("li", [tag("b", name(bid)), ` ${wants(bid)}`], bid.kind)),
      ...(hidden > 0 ? [tag("li", `And ${hidden} more`)] : []),
    ], "bids"),
    tag("p", explain(lends, borrows, rate), "rule"),
    tag("div", terms.map(({ days }) => choice(days, days === term.days)), "terms"),
  );
}

function showOffers(shown, hidden, { mine, name, lends, borrows, rate }) {
  const rows = shown.map((bid) => {
    const rateLabel =
      bid.kind === "lend"
        ? `Minimum yearly rate: ${percent(bid.rate)}`
        : `Maximum yearly rate: ${percent(bid.rate)}`;
    return tag(
      "li",
      [tag("b", name(bid)), tag("span", rateLabel), tag("strong", `${bid.amount} USDC`)],
      `${bid.kind}${mine(bid) ? " mine" : ""}`,
    );
  });
  if (hidden > 0) rows.push(tag("li", `And ${hidden} more offer${hidden === 1 ? "" : "s"}`, "more"));
  $("offers").replaceChildren(...rows);
  const explanation = $("round-explanation");
  if (explanation) explanation.textContent = explain(lends, borrows, rate);
}

function choice(days, pressed) {
  const element = button(`${days} days`, () => chooseTerm(days));
  element.setAttribute("aria-pressed", pressed);
  return element;
}

function explain(lends, borrows, rate) {
  const rule = "Matched offers receive the same rate at round close; unmatched offers are returned.";
  if (rate !== null) return `If the round closed now, the rate would be ${percent(rate)} per year. ${rule}`;
  if (lends.length && borrows.length)
    return `No match yet: the current rates do not overlap. ${rule}`;
  if (lends.length) return `Waiting for a compatible borrower. ${rule}`;
  if (borrows.length) return `Waiting for a lender. ${rule}`;
  return `No offers yet. Lenders choose a minimum yearly rate; borrowers choose a maximum. ${rule}`;
}

function dial(bids, top, rate, lastRate) {
  const main = rate ?? lastRate;
  const last = lastRate !== null ? "last round's rate" : "no rate yet";
  const caption = rate !== null ? "if it closed now" : last;
  const ticks = Array.from({ length: 61 }, (_, index) => {
    const [x1, y1] = point(index / 60, RING.scale);
    const [x2, y2] = point(index / 60, RING.scale - (index % 10 ? 5 : 12));
    return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" />`;
  });
  const arcs = bids.map(({ rate, kind }, index) => {
    const ends = kind === "lend" ? [rate / top, 1] : [0, rate / top];
    const radius = RING.bids - index * RING.step;
    return `<path class="${kind}" d="${arc(radius, ...ends)}" />${node(rate / top, radius)}`;
  });
  const [handX, handY] = point((rate ?? 0) / top, RING.time);
  const [tailX, tailY] = point((rate ?? 0) / top, 176);
  const hand = `<line class="hand" x1="${tailX}" y1="${tailY}" x2="${handX}" y2="${handY}" />`;
  return `
    <svg class="dial" viewBox="0 0 600 600" role="img" aria-label="${
      main === null ? "No rate yet" : `${percent(main)}, ${caption}`
    }">
      <circle cx="300" cy="300" r="${RING.time}" />
      <circle class="time" cx="300" cy="300" r="${RING.time}" transform="rotate(-90 300 300)"
        stroke-dasharray="${EDGE}" stroke-dashoffset="${EDGE * (1 - time.left)}" />
      <path d="${arc(RING.scale, 0, 1)}" />
      ${ticks.join("")}
      ${arcs.join("")}
      ${rate === null ? "" : hand}
      <text class="rate" x="300" y="324">${main === null ? "–" : percent(main)}</text>
      <text x="300" y="362">${caption}</text>
      <text x="112" y="512">0%</text>
      <text x="488" y="512">${top / 100}%</text>
    </svg>`;
}

/** Where a part of the scale is, on a ring this wide. */
function point(part, radius) {
  const angle = ((START + SWEEP * part) * Math.PI) / 180;
  return [MIDDLE + Math.cos(angle) * radius, MIDDLE + Math.sin(angle) * radius].map((place) =>
    Number(place.toFixed(2)),
  );
}

function node(part, radius) {
  const [x, y] = point(part, radius);
  return `<circle class="node" cx="${x}" cy="${y}" r="5" />`;
}

function arc(radius, from, to) {
  const long = SWEEP * (to - from) > 180 ? 1 : 0;
  return `M ${point(from, radius)} A ${radius} ${radius} 0 ${long} 1 ${point(to, radius)}`;
}
