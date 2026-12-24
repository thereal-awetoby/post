// The examples on the wall. They take turns, and each one's letter flies into
// the painting, until a visitor picks one.

import { $ } from "./dom.js";
import { calm } from "./flight.js";
import { sendLetter } from "./stage.js";

const TURN = 6_000;
/** When a letter gets to each point on its way up. */
const WAY = { signed: 500, sealed: 1_200, checked: 1_900 };
const ARRIVAL = 2_600;

export function playExamples() {
  const lines = [...$("examples").children];
  let current = -1;
  let turns = 0;

  function show(index) {
    current = index;
    for (const [place, line] of lines.entries()) line.classList.toggle("on", place === index);
    const letter = sendLetter(lines[index].firstElementChild);
    for (const [step, time] of Object.entries(WAY)) setTimeout(letter.reach, time, step);
    setTimeout(letter.arrive, ARRIVAL, true);
  }

  for (const [index, line] of lines.entries()) {
    line.firstElementChild.addEventListener("click", () => {
      clearInterval(turns);
      show(index);
    });
  }
  if (calm) return;
  const wall = $("wall");
  const next = () => {
    if (!document.hidden && wall.classList.contains("hung")) show((current + 1) % lines.length);
  };
  const start = () => {
    turns = setInterval(next, TURN);
    next();
  };
  wall.addEventListener("hung", start, { once: true });
}
