// The way of a letter, from where it was written to the star in the painting:
// over to the line below the star, and up along it as Stellar gets on with it.

import { $, tag } from "./dom.js";

/** What happens to an email, and how much of the way up that is. */
const STEPS = { signed: ["Signed", 0.36], sealed: ["Sealed", 0.6], checked: ["Checked", 0.84] };

export const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
export const mix = (a, b, part) => a + (b - a) * part;
export const clamp = (value) => Math.min(1, Math.max(0, value));
export const settle = (value) => 1 - (1 - clamp(value)) ** 3;

/**
 * Letters fly in `room`, and `star` says where in it the star is. `land` is
 * called when one gets there.
 */
export function createFlights(room, star, land) {
  const holder = $("holder");
  let flight = null;
  let last = 0;

  $("climb").append(
    ...Object.values(STEPS).map(([name, height]) => {
      const step = tag("li", tag("span", name));
      step.style.setProperty("--height", height);
      return step;
    }),
  );

  /** Sends a letter off from an element. Returns how to tell it what has happened. */
  function send(from) {
    if (calm || !star()) return { reach() {}, arrive() {} };
    const [box, base] = [from, room].map((element) => element.getBoundingClientRect());
    const start = [box.left + box.width / 2 - base.left, box.top + box.height / 2 - base.top];
    const element = tag("div", "", "flying");
    element.setAttribute("aria-hidden", "true");
    room.append(element);
    flight?.element.remove();
    const own = { element, start, at: 0, goal: 0.2, spin: 0, fallen: 0 };
    if (!flight) requestAnimationFrame(begin);
    flight = own;
    const steps = [...$("climb").children];
    for (const step of steps) step.classList.remove("done");
    holder.classList.add("climbing");
    return {
      reach(name) {
        const index = Object.keys(STEPS).indexOf(name);
        if (flight !== own || index < 0) return;
        own.goal = STEPS[name][1];
        setTimeout(() => steps[index].classList.add("done"), 450);
      },
      /** `well` is false if nothing came of it: then it falls away. */
      arrive(well) {
        if (flight !== own) return;
        own.goal = well ? 1 : own.at;
        own.lost = !well;
        if (well) for (const step of steps) step.classList.add("done");
      },
    };
  }

  function begin(now) {
    last = now;
    move(now);
  }

  function move(now) {
    const passed = Math.min(0.05, (now - last) / 1000);
    last = now;
    travel(passed);
    if (flight) requestAnimationFrame(move);
  }

  function travel(passed) {
    const own = flight;
    const [x, y] = star();
    const [box, base] = [holder, room].map((element) => element.getBoundingClientRect());
    const foot = [x, box.top - base.top + box.height * 0.94];
    own.at += (own.goal - own.at) * Math.min(1, passed * (own.goal === 1 ? 5.5 : 3.2));
    own.spin += passed * mix(5.5, 1.6, own.at);
    const over = clamp(own.at / 0.24);
    const up = clamp((own.at - 0.24) / 0.76);
    const arc = settle(over);
    const place = [
      mix(own.start[0], foot[0], arc) + Math.sin(own.spin * 0.7) * 7 * (1 - up) * over,
      mix(mix(own.start[1], foot[1], arc) - Math.sin(Math.PI * arc) * 90, y, up),
    ];
    const size = mix(mix(1, 0.62, arc), 0.5, up);
    if (own.lost) own.fallen += passed * 1.8;
    const [tilt, turn] = [Math.sin(own.spin) * 12 - 6, Math.sin(own.spin * 1.3) * 48];
    own.element.style.transform =
      `translate(${place[0]}px, ${place[1] + 60 * own.fallen ** 2}px) translate(-50%, -50%) ` +
      `scale(${size}) rotate(${tilt}deg) rotateY(${turn}deg)`;
    own.element.style.opacity = 1 - own.fallen;
    if (own.at < 0.985 && own.fallen < 1) return;
    own.element.remove();
    holder.classList.remove("climbing");
    flight = null;
    if (!own.lost) land();
  }

  return { send, busy: () => flight !== null };
}
