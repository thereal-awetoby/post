// The inbox: the newest answer is open, the ones before it are one line each.

import { $, brief, button, clock, EXPLORER, link, tag } from "./dom.js";

/** What an email goes through. The last one is done when the answer is here. */
const STEPS = { signed: "Signed", sealed: "Sealed", checked: "Checked", sent: "On Stellar" };

/** Letters that have been on screen, so that only new ones are stamped. */
const seen = new Set();
let shown = "";

/** `send` sends an email with this subject, `inspect` shows the one a letter answers. */
export function showLetters(letters, { send, inspect, old }) {
  // Redrawing would close what the visitor has opened.
  const now = JSON.stringify(letters);
  if (now === shown) return;
  shown = now;
  $("empty").hidden = letters.length > 0;
  $("letters").replaceChildren(
    ...letters.map((letter, index) => {
      const later = letters.slice(0, index);
      const item = open(letter, later, { send, inspect });
      item.firstChild.open = index === 0;
      const id = `${letter.time} ${letter.subject}`;
      item.classList.toggle("new", !old && !seen.has(id));
      seen.add(id);
      return item;
    }),
  );
}

/** Shows how far an email has come. `reach` marks another step as done. */
export function showSending(subject) {
  $("empty").hidden = true;
  const steps = Object.entries(STEPS).map(([name, label]) => {
    const step = tag("li", label);
    step.dataset.name = name;
    return step;
  });
  const track = tag("ol", steps);
  const item = tag("li", [tag("p", brief(subject)), track], "sending");
  $("letters").prepend(item);
  shown = "";
  return {
    item,
    reach(name) {
      const index = steps.findIndex(({ dataset }) => dataset.name === name);
      if (index < 0) return;
      for (const step of steps.slice(0, index + 1)) step.classList.add("done");
      track.style.setProperty("--part", (index + 1) / steps.length);
    },
  };
}

function open({ subject, text, actions, hash, time, about }, later, { send, inspect }) {
  const words = tag("div", "", "letter");
  if (about) words.append(tag("p", `You wrote: ${brief(about.subject)}`, "about"));
  words.append(...text.map((line) => tag("p", line)));

  const row = tag("div", "", "actions");
  for (const action of actions) {
    const used = later.some((letter) => letter.about?.subject === action.subject);
    const left = (action.until ?? Infinity) - Date.now();
    if (used || left <= 0) continue;
    const element = button(action.label, () => send(action.subject));
    if (left < Infinity) setTimeout(() => element.remove(), left);
    row.append(element);
  }
  if (about) row.append(button("See what Stellar saw", () => inspect(about), "second"));
  if (row.children.length) words.append(row);

  const heading = tag("summary", [tag("h3", subject), tag("time", clock(time))]);
  const letter = tag("details", [heading, words], hash ? "stamped" : "");
  if (hash) letter.append(postmark(hash, time));
  return tag("li", letter);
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
      <path id="arc-${hash}" d="M 50 87.5 a 37.5 37.5 0 1 1 .01 0" />
      <text font-size="10.4" letter-spacing="1.1">
        <textPath href="#arc-${hash}" startOffset="50%">STELLAR TESTNET</textPath>
      </text>
      <text x="50" y="48" font-size="12">${date}</text>
      <text x="50" y="63" font-size="14">${clock(time)}</text>
    </svg>`;
  return mark;
}
