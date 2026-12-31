// The inbox: a row for each letter, and the page of one. On phones the page is
// a sheet that comes up from below. What happened in your own account looks the
// same, because the server tells it in letters too.

import { $, brief, button, clock, EXPLORER, icon, link, moment, tag } from "./dom.js";

/** What an email goes through. The last one is done when the answer is here. */
const STEPS = { signed: "Signed", sealed: "Sealed", checked: "Checked", sent: "On Stellar" };

/** What letters are about, by their subject: a picture, a few words, and which way money went. */
const KINDS = [
  [/^Your account is open/, "mail", () => "Your account is open"],
  [/^You got (?<sum>\S+) test dollars/, "mail", () => "Account opened", "+"],
  [/^You have (?<sum>\S+) USDC/, "sync", () => "Your balance"],
  [/^Confirm (?<sum>\S+) USDC to/, "clock", () => "Please confirm"],
  [/^Sent (?<sum>\S+) USDC to (?<who>\S+)/, "out", ({ who }) => `To ${short(who)}`, "−"],
  [/^(?<who>\S+) sent you (?<sum>\S+) USDC/, "in", ({ who }) => `From ${short(who)}`, "+"],
  [/^Your (?<sum>\S+) USDC is in the next round/, "lend", () => "Offer to lend", "−"],
  [/^Offered (?<sum>\S+) USDC/, "lend", () => "Offer to lend", "−"],
  [/^Took back (?<sum>\S+) USDC/, "in", () => "Offer taken back", "+"],
  [/^(?<sum>\S+) USDC came back/, "in", () => "Not lent", "+"],
  [/^Lent (?<sum>\S+) USDC at (?<rate>\S+)/, "lend", ({ rate }) => `Lent at ${rate}`],
  [/^(?<sum>\S+) USDC is back/, "in", () => "Loan paid back", "+"],
];

const idOf = ({ time, subject }) => `${time} ${subject}`;
const short = (who) => (who.length > 40 ? `${who.slice(0, 6)}…${who.slice(-6)}` : who);
/** What the page says as long as there are no letters. */
const invitation = [...$("page").childNodes];
/** The letters that have been open. */
const read = new Set();

let latest = [];
let actions = null;
let rows = new Map();
let open = null;
let drawn = "";

$("page").addEventListener("click", ({ target }) => target.closest(".close") && lift(false));
document.addEventListener("keydown", ({ key }) => key === "Escape" && lift(false));
document.addEventListener("click", (event) => {
  // The way it took, because what was pressed may be gone from the page by now.
  const inside = event.composedPath().some(({ id }) => ["page", "compose", "letters"].includes(id));
  if (!inside) lift(false);
});
pullDown($("page"));

/** `does` has `send` for an email with this subject, and `inspect` for the one a letter answers. */
export function showLetters(letters, does, { first = false, answered = false, news = false } = {}) {
  const now = JSON.stringify(letters);
  if (now === drawn) return;
  drawn = now;
  [latest, actions] = [letters, does];
  if (first) for (const letter of letters) read.add(idOf(letter));
  rows = new Map(letters.map((letter) => [idOf(letter), row(letter)]));
  $("letters").replaceChildren(...[...rows.values()].map((element) => tag("li", element)));
  $("none").hidden = letters.length > 0;
  if (!letters.length) {
    lift(false);
    return $("page").replaceChildren(...invitation);
  }
  // Letters that come by themselves don't push away the one that is being read.
  const isAsked = answered || (news && !document.body.classList.contains("reading"));
  turnTo(isAsked || !rows.has(open) ? idOf(letters[0]) : open, isAsked);
  if (answered) lift(true);
}

/** Shows how far an email has come. `reach` marks another step as done. */
export function showSending(subject) {
  const steps = Object.entries(STEPS).map(([name, label]) => {
    const step = tag("li", label);
    step.dataset.name = name;
    return step;
  });
  const track = tag("ol", steps);
  mark(null);
  drawn = "";
  $("page").classList.remove("fresh");
  $("page").classList.add("sending");
  $("page").replaceChildren(tag("h3", brief(subject)), track);
  lift(true);
  return {
    reach(name) {
      const index = steps.findIndex(({ dataset }) => dataset.name === name);
      if (index < 0) return;
      for (const step of steps.slice(0, index + 1)) step.classList.add("done");
      track.style.setProperty("--part", (index + 1) / steps.length);
    },
  };
}

/** Brings the sheet up in the mailbox, or puts it away. In a wide window there is none. */
function lift(yes) {
  document.body.classList.toggle("reading", yes && document.body.dataset.open === "mailbox");
}

function turnTo(id, fresh = false) {
  read.add(id);
  mark(id);
  const at = latest.findIndex((letter) => idOf(letter) === id);
  $("page").classList.remove("sending");
  $("page").classList.toggle("fresh", fresh);
  $("page").replaceChildren(...page(latest[at], latest.slice(0, at)));
}

/** Marks the letter that is open, and those that never were. */
function mark(id) {
  open = id;
  for (const [key, element] of rows) {
    element.setAttribute("aria-current", key === id);
    element.classList.toggle("unread", !read.has(key));
  }
}

function row(letter) {
  const [pattern, picture, words, sign = ""] =
    KINDS.find(([kind]) => kind.test(letter.subject)) ?? [];
  const { sum, ...parts } = letter.subject.match(pattern ?? /^/).groups ?? {};
  const element = button(
    [
      tag("span", icon(picture ?? "mail"), "badge"),
      tag("b", words?.(parts) ?? letter.subject),
      tag("time", moment(letter.time)),
      ...(sum ? [tag("span", sign + sum, "sum")] : []),
    ],
    () => {
      turnTo(idOf(letter));
      lift(true);
    },
  );
  element.setAttribute("aria-label", `${letter.subject}, ${moment(letter.time)}`);
  return element;
}

function page({ subject, text, actions: next, hash, time, about }, later) {
  const close = button(icon("close"), () => {}, "close");
  close.setAttribute("aria-label", "Close");
  const parts = [close, tag("h3", subject.replace(/\b[GC][A-Z2-7]{55}\b/, short))];
  if (hash) parts.splice(1, 0, postmark(hash, time));
  if (about?.original) parts.push(tag("p", `You wrote: ${brief(about.subject)}`, "about"));
  parts.push(...text.map((line) => tag("p", line)));

  const choices = tag("div", "", "actions");
  for (const action of next) {
    const used = later.some((letter) => letter.about?.subject === action.subject);
    const left = (action.until ?? Infinity) - Date.now();
    if (used || left <= 0) continue;
    const element = button(action.label, () => actions.send(action.subject, element), "button");
    if (left < Infinity) setTimeout(() => element.remove(), left);
    choices.append(element);
  }
  if (about) {
    const look = () => actions.inspect({ hash, ...about });
    choices.append(button("What Stellar saw", look, "button quiet"));
  } else if (hash) {
    const proof = link("See it on Stellar", `${EXPLORER}/tx/${hash}`);
    proof.className = "button quiet";
    choices.append(proof);
  }
  if (choices.children.length) parts.push(choices);
  return parts;
}

/** Links to the transaction. The tilt differs by letter, but stays the same. */
function postmark(hash, time) {
  const mark = link("", `${EXPLORER}/tx/${hash}`);
  const date = new Date(time).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  mark.className = "postmark";
  mark.style.setProperty("--tilt", `${(parseInt(hash.slice(0, 2), 16) % 25) - 12}deg`);
  mark.setAttribute("aria-label", `On Stellar since ${clock(time)}. See the transaction`);
  mark.innerHTML = `
    <svg viewBox="0 0 100 100" aria-hidden="true">
      <circle cx="50" cy="50" r="47" stroke-width="2.4" />
      <circle cx="50" cy="50" r="30" stroke-width="1.4" />
      <path id="arc" d="M 50 87.5 a 37.5 37.5 0 1 1 .01 0" />
      <text font-size="10.4" letter-spacing="1.1">
        <textPath href="#arc" startOffset="50%">STELLAR TESTNET</textPath>
      </text>
      <text x="50" y="48" font-size="12">${date}</text>
      <text x="50" y="63" font-size="14">${clock(time)}</text>
    </svg>`;
  return mark;
}

/** Lets a finger pull the sheet down and away. */
function pullDown(sheet) {
  let from = null;
  let way = 0;
  const start = ({ touches }) => {
    from = sheet.scrollTop <= 0 ? touches[0].clientY : null;
    way = 0;
  };
  const move = ({ touches }) => {
    if (from === null) return;
    way = Math.max(0, touches[0].clientY - from);
    sheet.style.transition = "none";
    sheet.style.transform = `translateY(${way}px)`;
  };
  const end = () => {
    sheet.style.transition = sheet.style.transform = "";
    if (way > 90) lift(false);
    from = null;
  };
  sheet.addEventListener("touchstart", start, { passive: true });
  sheet.addEventListener("touchmove", move, { passive: true });
  sheet.addEventListener("touchend", end);
  sheet.addEventListener("touchcancel", end);
}
