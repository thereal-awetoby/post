// The inbox: a line for each letter, and next to them the page of one.

import { $, brief, button, clock, EXPLORER, link, tag } from "./dom.js";

/** What an email goes through. The last one is done when the answer is here. */
const STEPS = { signed: "Signed", sealed: "Sealed", checked: "Checked", sent: "On Stellar" };

const idOf = ({ time, subject }) => `${time} ${subject}`;
/** What the page says as long as there are no letters. */
const invitation = [...$("page").childNodes];
/** The letters that have been open. */
const read = new Set();

let latest = [];
let actions = null;
let rows = new Map();
let open = null;
let drawn = "";

/** `does` has `send` for an email with this subject, and `inspect` for the one a letter answers. */
export function showLetters(letters, does, { first = false, answered = false } = {}) {
  const now = JSON.stringify(letters);
  if (now === drawn) return;
  drawn = now;
  [latest, actions] = [letters, does];
  if (first) for (const letter of letters) read.add(idOf(letter));
  rows = new Map(letters.map((letter) => [idOf(letter), row(letter)]));
  $("letters").replaceChildren(...[...rows.values()].map((element) => tag("li", element)));
  if (!letters.length) return $("page").replaceChildren(...invitation);
  // Letters that come by themselves don't push away the one that is being read.
  turnTo(answered || !rows.has(open) ? idOf(letters[0]) : open, answered);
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
  $("page").className = "sending";
  $("page").replaceChildren(tag("h3", brief(subject)), track);
  return {
    reach(name) {
      const index = steps.findIndex(({ dataset }) => dataset.name === name);
      if (index < 0) return;
      for (const step of steps.slice(0, index + 1)) step.classList.add("done");
      track.style.setProperty("--part", (index + 1) / steps.length);
    },
  };
}

function turnTo(id, fresh = false) {
  read.add(id);
  mark(id);
  const at = latest.findIndex((letter) => idOf(letter) === id);
  $("page").className = fresh ? "fresh" : "";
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
  const parts = [tag("b", letter.subject), tag("time", clock(letter.time)), tag("span", letter.text[0])];
  return button(parts, () => {
    turnTo(idOf(letter));
    $("page").scrollIntoView({ block: "nearest" });
  });
}

function page({ subject, text, actions: next, hash, time, about }, later) {
  const parts = [tag("h3", subject)];
  if (hash) parts.unshift(postmark(hash, time));
  if (about) parts.push(tag("p", `You wrote: ${brief(about.subject)}`, "about"));
  parts.push(...text.map((line) => tag("p", line)));

  const choices = tag("div", "", "actions");
  for (const action of next) {
    const used = later.some((letter) => letter.about?.subject === action.subject);
    const left = (action.until ?? Infinity) - Date.now();
    if (used || left <= 0) continue;
    const element = button(action.label, () => actions.send(action.subject, element));
    if (left < Infinity) setTimeout(() => element.remove(), left);
    choices.append(element);
  }
  if (about) {
    choices.append(button("See what Stellar saw", () => actions.inspect(about), "second"));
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
