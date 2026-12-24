// The way from the opening into the gallery. At first the painting fills the
// window. Scrolling steps back from it, until it hangs in its frame next to the
// mailbox. A letter that is sent flies into it and climbs as Stellar gets on.

import { $, tag } from "./dom.js";
import { createPainting } from "./painting.js";

/** What happens to an email, and how much of the way up to Mercury that is. */
const STEPS = { signed: ["Signed", 0.36], sealed: ["Sealed", 0.6], checked: ["Checked", 0.84] };
const [NIGHT, SUNRISE] = [900, 3600];
/** Seconds between the letters that fly by themselves, and how long they take. */
const [PAUSE, FLIGHT] = [7, 3.6];
/** After this many frames in a row that took this long, in seconds, the picture gets coarser. */
const [LATE, SLOW] = [24, 0.045];

const mix = (a, b, part) => a + (b - a) * part;
const clamp = (value) => Math.min(1, Math.max(0, value));
const ease = (value) => (value < 0.5 ? 4 * value ** 3 : 1 - (2 - 2 * value) ** 3 / 2);
const settle = (value) => 1 - (1 - clamp(value)) ** 3;

const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
const [stage, wall, canvas, gilt, holder] = ["stage", "wall", "painting", "gilt", "holder"].map($);

let painting = null;
/** Sizes that only change with the window. */
let sizes = null;
/** How far the visitor has stepped back, and where the picture is then. */
let out = 0;
let picture = null;
/** Where the letter in his hand is. */
let star = null;
let pointer = [0, 0];
let aim = [0, 0];
let started = 0;
/** The letter that is on its way: where it is, and where it may go for now. */
let flight = null;
let ripple = [1, 0];
let flash = 0;
let last = 0;
let late = 0;
let sharpness = 1;

$("climb").append(
  ...Object.values(STEPS).map(([name, height]) => {
    const step = tag("li", tag("span", name));
    step.style.setProperty("--height", height);
    return step;
  }),
);

export async function openStage() {
  measure();
  new ResizeObserver(measure).observe(wall);
  addEventListener("scroll", step, { passive: true });
  const paint = () => createPainting(canvas, "/art", innerWidth < 760);
  try {
    painting = await paint();
  } catch (error) {
    // The style sheet has a picture for browsers that can't draw it.
    console.warn("The painting stays still:", error.message);
    document.documentElement.classList.add("flat");
    return;
  }
  // Phones take the graphics away from pages in the background.
  canvas.addEventListener("webglcontextlost", (event) => event.preventDefault());
  canvas.addEventListener("webglcontextrestored", async () => (painting = await paint()));
  addEventListener("pointermove", ({ clientX, clientY }) => {
    aim = [clientX / innerWidth - 0.5, clientY / innerHeight - 0.5].map((value) => -2 * value);
  });
  let seen = true;
  new IntersectionObserver(([{ isIntersecting }]) => {
    if (isIntersecting && !seen) requestAnimationFrame(draw);
    seen = isIntersecting;
  }).observe(canvas);
  requestAnimationFrame(function begin(now) {
    started = now;
    canvas.animate({ opacity: [0, 1] }, 600);
    draw(now);
  });

  function draw(now) {
    if (!calm && seen) requestAnimationFrame(draw);
    frame(now);
  }
  if (calm) addEventListener("resize", () => requestAnimationFrame(draw));
}

function measure() {
  const [place, room] = [holder, wall].map((element) => element.getBoundingClientRect());
  const hung = [place.left - room.left, place.top - room.top, place.width, place.height].map(
    Math.round,
  );
  // Without the way in, the painting only hangs in its frame, further down.
  if (calm) canvas.style.height = `${hung[1] + hung[3]}px`;
  const [width, height] = [canvas.clientWidth, canvas.clientHeight];
  // More dots than this only cost time.
  const sharp = Math.min(devicePixelRatio, width < 760 ? 1.75 : 2);
  const ratio = Math.min(sharp, Math.sqrt(4_200_000 / (width * height))) * sharpness;
  sizes = { width, height, hung, ratio, pin: stage.offsetHeight - wall.offsetHeight };
  const dots = [width, height].map((value) => Math.round(value * ratio));
  if (canvas.width !== dots[0] || canvas.height !== dots[1]) [canvas.width, canvas.height] = dots;
  step();
}

/**
 * Steps back from the painting: 0 is in it, 1 is in the gallery. The gold frame
 * goes around the picture, wherever that is. The mailbox hangs to the left of
 * it, or below it on a phone, and comes in from there as the picture makes room.
 */
function step() {
  const { width, height, hung, pin } = sizes;
  out = calm ? 1 : ease(clamp((scrollY / pin) * 1.06));
  picture = [0, 0, width, height].map((side, index) => mix(side, hung[index], out));
  const [left, top, wide, tall] = picture;
  gilt.style.transform = `translate(${left}px, ${top}px)`;
  gilt.style.width = `${wide}px`;
  gilt.style.height = `${tall}px`;
  wall.style.setProperty("--out", out.toFixed(4));
  wall.style.setProperty("--shift", `${left - hung[0]}px`);
  wall.style.setProperty("--drop", `${top + tall - hung[1] - hung[3]}px`);
  wall.classList.toggle("hung", out > 0.98);
}

/** Draws fewer dots on devices that are too slow for all of them. */
function keepUp(passed) {
  late = passed > SLOW && passed < 1 ? late + 1 : 0;
  if (late < LATE || sharpness < 0.6) return;
  late = 0;
  sharpness *= 0.75;
  measure();
}

function frame(now) {
  const time = now / 1000;
  keepUp(time - last);
  const passed = Math.min(0.05, time - last);
  last = time;
  const morning = calm ? 1 : ease(clamp((now - started - NIGHT) / SUNRISE));
  const drawn = calm ? 1 : settle((now - started - 250) / 2600);
  pointer = pointer.map((value, axis) => value + (aim[axis] - value) * Math.min(1, passed * 3.5));
  if (flight) travel(passed);
  ripple[0] = Math.min(1, ripple[0] + passed / 1.6);
  flash = Math.max(0, flash - passed / 1.8);

  const idle = calm || flight ? null : ((time - started / 1000 - 4.6) % (PAUSE + FLIGHT)) / FLIGHT;
  const letter = idle !== null && idle > 0 && idle < 1 ? idle : null;
  if (letter !== null && letter > 0.965 && ripple[0] === 1) ripple = [0, 0.5];

  star = painting.render({
    picture,
    words: 1 - out,
    ratio: sizes.ratio,
    time: calm ? 8 : time % 3600,
    dusk: 1 - morning,
    sun: mix(0.5, 1.06, morning),
    glow: mix(1.15, 0.36, morning) + 0.8 * flash + 0.3 * (1 - ripple[0]) * ripple[1],
    drawn,
    pointer: calm ? [0, 0] : pointer,
    letter,
    ripple,
  });
  holder.style.setProperty("--star-x", `${star[0] - picture[0]}px`);
  holder.style.setProperty("--star-y", `${star[1] - picture[1]}px`);
}

/** Sends a letter off from an element. Returns how to tell it what has happened. */
export function sendLetter(from) {
  if (!painting || calm || !star) return { reach() {}, arrive() {} };
  const [box, room] = [from.getBoundingClientRect(), wall.getBoundingClientRect()];
  const start = [box.left + box.width / 2 - room.left, box.top + box.height / 2 - room.top];
  const element = tag("div", "", "flying");
  element.setAttribute("aria-hidden", "true");
  wall.append(element);
  flight?.element.remove();
  const own = { element, start, at: 0, goal: 0.2, spin: 0, fallen: 0 };
  flight = own;
  for (const item of $("climb").children) item.classList.remove("done");
  holder.classList.add("climbing");
  return {
    reach(name) {
      const index = Object.keys(STEPS).indexOf(name);
      if (flight !== own || index < 0) return;
      own.goal = STEPS[name][1];
      setTimeout(() => $("climb").children[index].classList.add("done"), 450);
    },
    /** `well` is false if nothing came of it: then it falls away. */
    arrive(well) {
      own.goal = well ? 1 : own.at;
      own.lost = !well;
      if (well) for (const item of $("climb").children) item.classList.add("done");
    },
  };
}

/** Out of the mailbox, over to the line below the star, and up along it. */
function travel(passed) {
  const own = flight;
  const [x, y] = star;
  const [, top, , tall] = sizes.hung;
  const foot = [x, top + tall * 0.94];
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
  if (!own.lost) [ripple, flash] = [[0, 1], 1];
  own.element.remove();
  holder.classList.remove("climbing");
  flight = null;
}
