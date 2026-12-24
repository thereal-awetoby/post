// The scene behind the page: we stand on the floor of a vault and look up
// through its open eye. Letters rise through it and end up as stars. Scrolling
// lifts us out into the night, and the end of the page brings us back down.

import { $ } from "./dom.js";

/** The eye's part of the picture's width. */
const EYE = 0.393;
/** The turning letter comes as one picture with its frames in a grid. */
const FRAMES = 36;
const COLUMNS = 6;
const FRAME = 220;
/** The stars continue the 24 lines of rosettes on the vault. */
const LINES = 24;
const RINGS = 13;
const TURN = Math.PI * 2;
const FLIGHT = 1_700;
const OPENING = 2_600;

const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
const [sky, air, flight] = ["sky", "air", "flight"].map((id) => $(id).getContext("2d"));
const sheet = new Image();
sheet.src = "/art/letter.webp";
const [silver, gold] = ["#e4ebff", "#ffdf9e"].map(drawStar);
const words = splitWords($("statement"));
const between = (low, high) => low + Math.random() * (high - low);
const limit = (value, low = 0, high = 1) => Math.min(high, Math.max(low, value));

const stars = Array.from({ length: RINGS * LINES }, (_, index) => {
  const ring = Math.floor(index / LINES);
  return {
    angle: (((index % LINES) + (ring % 2) / 2) / LINES) * TURN,
    distance: 0.46 * 1.17 ** ring,
    picture: Math.random() < 0.3 ? gold : silver,
    phase: Math.random() * TURN,
  };
});
const dust = Array.from({ length: 280 }, () => ({
  angle: Math.random() * TURN,
  distance: 2.6 * Math.sqrt(Math.random()),
  size: between(0.4, 1.1),
}));
const letters = Array.from({ length: 16 }, (_, index) => ({
  angle: (index * 2.4) % TURN,
  start: index / 16,
  seconds: between(20, 30),
  spin: between(7, 13),
  tilt: between(0, TURN),
}));
const motes = Array.from({ length: 34 }, () => ({
  angle: between(-0.95, 0.3),
  distance: between(1.15, 2.5),
  phase: Math.random() * TURN,
}));
const flights = [];

let width = 0;
let height = 0;
/** Radius of the eye on the screen. */
let eye = 0;
/** What part of the lending round is over, and what to write beside it. */
let round = { done: 0, label: "" };
/** When the picture of the vault was there. */
let opened = Infinity;

/** Shows how far the lending round is: a point that goes once round the eye. */
export function setRound(done, label) {
  round = { done, label };
}

/** Lets a letter fly from an element on the page up to the stars. */
export function post(element) {
  if (calm) return;
  const box = element.getBoundingClientRect();
  flights.push({ x: box.left + box.width / 2, y: box.top + box.height / 2, start: performance.now() });
}

addEventListener("resize", resize);
resize();
$("sky").style.backgroundImage = `url(${drawGrain().toDataURL()})`;
$("vault").decode().finally(() => (opened = performance.now()));
requestAnimationFrame(draw);

function resize() {
  // Phones hide their address bar while scrolling. That's no reason to jump.
  if (innerWidth === width && Math.abs(innerHeight - height) < 140) return;
  width = innerWidth;
  height = innerHeight;
  const ratio = Math.min(devicePixelRatio, 2);
  for (const context of [sky, air, flight]) {
    context.canvas.width = width * ratio;
    context.canvas.height = height * ratio;
    context.scale(ratio, ratio);
  }
  eye = Math.max(Math.min(0.4 * height, 0.56 * width), 0.51 * width * EYE);
  $("vault").style.setProperty("--vault", `${(2 * eye) / EYE}px`);
}

function draw(now) {
  requestAnimationFrame(draw);
  drawFlights(now);
  const toEnd = document.documentElement.scrollHeight - height - scrollY;
  const risen = limit(scrollY / (1.1 * height));
  const above = Math.min(risen, limit(toEnd / (1.1 * height)));
  const closing = toEnd < scrollY;
  const label = $("clock");
  label.style.opacity = closing ? 0 : limit(1 - 3 * above);
  lightWords();
  // Halfway down the page, all of this is behind the text.
  if (scrollY > 4.6 * height && toEnd > 1.9 * height) return;

  const seconds = calm ? 0 : now / 1000;
  // At first we come in a little closer, while the light goes up.
  const start = calm ? 1 : 1 - (1 - limit((now - opened) / OPENING)) ** 3;
  const zoom = calm ? 1 : Math.exp(1.9 * above + 0.16 * (1 - start));
  const portrait = width < height ? -54 : 0;
  const turn = portrait + (closing ? -150 : 0) - 26 * above + 9 * (1 - start);
  const vault = $("vault");
  vault.style.visibility = above > 0.97 ? "hidden" : "visible";
  // Dark at first, not see-through, or the stars would shine through the stone.
  vault.style.filter = start < 1 ? `brightness(${start})` : "none";
  vault.style.opacity = calm ? 1 - above : limit(start * 8) * limit((1 - above) * 4);
  vault.style.transform = `rotate(${turn}deg) scale(${zoom})`;

  drawSky(seconds, above);
  air.clearRect(0, 0, width, height);
  if (above > 0.95) return;
  const light = start * (1 - above);
  drawOrbit(zoom, light, label);
  drawMotes(seconds, zoom, (turn * Math.PI) / 180, light);
  if (sheet.complete) drawLetters(seconds, zoom, light);
}

function drawSky(seconds, above) {
  sky.clearRect(0, 0, width, height);
  sky.save();
  sky.translate(width / 2, height / 2);
  const spin = seconds * 0.0035 + above * 0.4;
  const zoom = eye * (1 + 0.32 * above);
  // Leave the middle quiet: that's where the words are.
  const [wide, high] = above < 0.5 ? [0.86, 0.72] : [Math.min(1.7, (0.46 * width) / eye), 0.8];
  const place = (angle, distance) => {
    const x = Math.cos(angle + spin) * distance;
    const y = Math.sin(angle + spin) * distance;
    return [x * zoom, y * zoom, limit(Math.hypot(x / wide, y / high) * 2.2 - 1.9, 0.08)];
  };
  sky.fillStyle = "#cddaff";
  for (const { angle, distance, size } of dust) {
    const [x, y, light] = place(angle, distance);
    sky.globalAlpha = 0.5 * light;
    sky.fillRect(x, y, size, size);
  }
  for (const { angle, distance, picture, phase } of stars) {
    const [x, y, light] = place(angle, distance);
    if (Math.abs(x) > width / 2 + 40 || Math.abs(y) > height / 2 + 40) continue;
    const size = 16 + 22 * distance;
    sky.globalAlpha = light * (0.8 + 0.2 * Math.sin(seconds * 1.3 + phase));
    sky.drawImage(picture, x - size / 2, y - size / 2, size, size);
  }
  sky.restore();
}

/** A fine circle round the eye. The point on it is the time in the lending round. */
function drawOrbit(zoom, light, label) {
  const [x, y, radius] = [width / 2, height / 2, 1.3 * eye * zoom];
  air.globalAlpha = 0.42 * light;
  air.strokeStyle = air.fillStyle = "#fff";
  air.lineWidth = 1;
  air.beginPath();
  air.arc(x, y, radius, 0, TURN);
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    air.moveTo(x + dx * radius, y + dy * radius);
    air.lineTo(x + dx * width, y + dy * height);
  }
  air.stroke();
  air.globalAlpha = light;
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    air.fillRect(x + dx * radius - 2.5, y + dy * radius - 2.5, 5, 5);
  }

  label.textContent = round.label;
  if (width < 900) {
    label.style.transform = `translate(${width / 2}px, ${height - 52}px) translateX(-50%)`;
    return;
  }
  const angle = round.done * TURN - TURN / 4;
  const [px, py] = [x + Math.cos(angle) * radius, y + Math.sin(angle) * radius];
  air.fillStyle = "#f3c676";
  air.beginPath();
  air.arc(px, py, 5, 0, TURN);
  air.fill();
  const side = Math.cos(angle) < 0 ? -1 : 1;
  const shift = side < 0 ? "-100%" : "0";
  const row = limit(py - 12, 84, height - 40);
  label.style.transform = `translate(${px + side * 18}px, ${row}px) translateX(${shift})`;
}

/** Dust in the beam of light that comes in through the eye. */
function drawMotes(seconds, zoom, turn, light) {
  air.fillStyle = "#ffcf9c";
  for (const { angle, distance, phase } of motes) {
    const wander = 0.06 * Math.sin(seconds * 0.21 + phase);
    const reach = eye * zoom * (distance + 0.09 * Math.sin(seconds * 0.17 + 2 * phase));
    air.globalAlpha = light * (0.3 + 0.3 * Math.sin(seconds * 0.9 + 3 * phase));
    const x = width / 2 + Math.cos(angle + turn + wander) * reach;
    const y = height / 2 + Math.sin(angle + turn + wander) * reach;
    air.fillRect(x, y, 2, 2);
  }
}

function drawLetters(seconds, zoom, light) {
  const shown = width < 700 ? 9 : letters.length;
  for (const { angle, start, seconds: lap, spin, tilt } of letters.slice(0, shown)) {
    const way = (seconds / lap + start) % 1;
    // From just above our heads to far away, always over the same spot on the floor.
    const away = 3.1 + 7.4 * way;
    const reach = ((0.93 * 10.5) / away) * eye * zoom;
    const at = angle + 1.5 * way + 0.02 * seconds;
    const last = limit((way - 0.88) / 0.12);
    const size = (Math.min(640, 1.9 * eye) / away) * Math.sqrt(zoom) * (1 - last);
    const x = width / 2 + Math.cos(at) * reach;
    const y = height / 2 + Math.sin(at) * reach;
    air.globalAlpha = light * limit(way * 9);
    drawLetter(air, x, y, size, seconds * spin + tilt * 6, tilt + way * 2);
    if (last > 0) {
      const flash = 40 * Math.sin(last * Math.PI);
      air.globalAlpha = light;
      air.drawImage(gold, x - flash / 2, y - flash / 2, flash, flash);
    }
  }
}

function drawFlights(now) {
  if (!flights.length) return;
  flight.clearRect(0, 0, width, height);
  for (const { x, y, start } of flights) {
    const way = (now - start) / FLIGHT;
    const rise = limit(way) ** 1.6;
    const [toX, toY] = [width / 2, 0.14 * height];
    const at = [
      x + (toX - x) * rise + 0.16 * width * Math.sin(rise * Math.PI),
      y + (toY - y) * rise,
    ];
    if (way < 1) {
      drawLetter(flight, ...at, 260 * (1 - rise) + 10, now * 0.034, 0.5 * Math.sin(way * 5));
    } else {
      const flash = 150 * Math.sin(limit((way - 1) * 2) * Math.PI);
      flight.drawImage(gold, toX - flash / 2, toY - flash / 2, flash, flash);
    }
  }
  while (flights.length && now - flights[0].start > 1.5 * FLIGHT) flights.shift();
}

function drawLetter(context, x, y, size, frame, tilt) {
  const index = Math.floor(frame) % FRAMES;
  context.save();
  context.translate(x, y);
  context.rotate(tilt);
  context.drawImage(
    sheet,
    (index % COLUMNS) * FRAME,
    Math.floor(index / COLUMNS) * FRAME,
    FRAME,
    FRAME,
    -size / 2,
    -size / 2,
    size,
    size,
  );
  context.restore();
}

/** A star with eight points and a little glow, to be copied many times. */
function drawStar(color) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const context = canvas.getContext("2d");
  const glow = context.createRadialGradient(64, 64, 0, 64, 64, 60);
  glow.addColorStop(0, `${color}8c`);
  glow.addColorStop(0.35, `${color}1f`);
  glow.addColorStop(1, `${color}00`);
  context.fillStyle = glow;
  context.fillRect(0, 0, 128, 128);
  context.fillStyle = color;
  context.beginPath();
  for (let point = 0; point < 16; point++) {
    const reach = point % 2 ? 5 : point % 4 ? 17 : 40;
    const angle = (point / 16) * TURN;
    context.lineTo(64 + Math.cos(angle) * reach, 64 + Math.sin(angle) * reach);
  }
  context.fill();
  return canvas;
}

/** Keeps the dark blues from showing as bands. */
function drawGrain() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 160;
  const context = canvas.getContext("2d");
  const pixels = context.createImageData(160, 160);
  for (let at = 0; at < pixels.data.length; at += 4) {
    pixels.data.fill(Math.random() < 0.5 ? 0 : 255, at, at + 3);
    pixels.data[at + 3] = Math.random() * 11;
  }
  context.putImageData(pixels, 0, 0);
  return canvas;
}

function splitWords(paragraph) {
  const spans = paragraph.textContent.trim().split(/\s+/).map((word) => {
    const span = document.createElement("span");
    span.textContent = word;
    return span;
  });
  paragraph.replaceChildren(...spans.flatMap((span) => [span, " "]));
  return spans;
}

/** The words of the statement light up one after the other. */
function lightWords() {
  const { top, height: tall } = $("statement").closest("section").getBoundingClientRect();
  $("statement").style.opacity = limit(1.4 - top / (0.4 * height));
  const part = calm ? 1 : limit((0.12 * height - top) / (tall - 1.2 * height));
  const lit = Math.round(part * words.length);
  for (const [index, word] of words.entries()) word.classList.toggle("lit", index < lit);
}
