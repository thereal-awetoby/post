// The living painting: Mercury on his column, a crowd below him, the sky behind.
// Each layer comes twice, as lit by the sun and as lit by the letter he holds
// up. The two are mixed here, so the letter really lights the scene.

import * as shaders from "./shaders.js";

/** What each layer shows, in metres of the scene: left, right, bottom, top. */
const AREA = {
  mercury: [-2.2, 3, 3.6, 15.8],
  back: [-4.35, 4.35, 0.8, 2.3],
  front: [-2.62, 2.62, 0.72, 2.22],
};
/** The letter in his hand, how tall people are, and the phone that emails come from. */
const STAR = [-0.95, 14.67];
const HEAD = 1.78;
const PHONE = [-0.33, 1.33];
/** The sky's picture is this wide and high. */
const SKY = [16, 9];
const LETTER_SHAPE = 540 / 780;
/** The layers, and what the second picture of each shows. */
const LAYERS = Object.entries({ sky: "night", mercury: "star", back: "star", front: "star" });

const mix = (a, b, part) => a + (b - a) * part;
const limit = (value) => Math.min(1, Math.max(0, value));
const smooth = (value) => value * value * (3 - 2 * value);

/**
 * Where things are in a picture of this size, in its own pixels, and how many
 * pixels a metre is. A tall picture shows more of the column and fewer people.
 * While there are words on it, Mercury makes room for them.
 */
function compose(width, height, words) {
  const wide = smooth(limit((width / height - 0.7) / 0.75));
  const aside = words * smooth(limit((0.95 - width / height) / 0.3));
  const front = mix(width * 0.43, Math.max(width * 0.2, height * 0.34), wide);
  return {
    star: [
      width * mix(mix(0.55, 0.655, wide), 0.7, aside),
      height * mix(mix(0.3, 0.2, wide), 0.42, aside),
    ],
    mercury: mix(Math.min(height * 0.092, width * 0.158), height * 0.108, wide),
    front,
    back: front * 0.68,
    heads: height - front * 0.73,
    ring: mix(width * 0.24, height * 0.17, wide),
  };
}

/** A layer's box, if this point of the scene is to be at this place. */
function boxOf([left, right, bottom, top], scale, [x, z], [atX, atY]) {
  const corner = [atX - (x - left) * scale, atY - (top - z) * scale];
  return [...corner, (right - left) * scale, (top - bottom) * scale];
}

/** Starts with pictures of half the size, so that it starts soon. */
export async function createPainting(canvas, folder) {
  const gl = canvas.getContext("webgl2", { antialias: false });
  if (!gl) throw new Error("This browser has no WebGL.");
  const programs = Object.fromEntries(
    Object.entries(shaders)
      .filter(([name]) => name !== "VERTEX")
      .map(([name, code]) => [name, program(gl, shaders.VERTEX, code)]),
  );
  const names = LAYERS.flatMap(([name, other]) => [`${name}-day`, `${name}-${other}`]);
  const textures = {};
  await Promise.all(
    [...names, "letter"].map(async (name) => {
      textures[name] = texture(gl, await load(`${folder}/${name}-small.webp`));
    }),
  );

  /** Swaps in the pictures of full size, one after the other. */
  async function refine() {
    for (const name of names) {
      const small = textures[name];
      textures[name] = texture(gl, await load(`${folder}/${name}.webp`));
      gl.deleteTexture(small);
    }
  }

  // Every layer is one rectangle.
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.enable(gl.BLEND);

  function draw(name, box, values, images = {}) {
    const { id, places } = programs[name];
    gl.useProgram(id);
    for (const [unit, [key, image]] of Object.entries(images).entries()) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, textures[image]);
      gl.uniform1i(places[key], unit);
    }
    const all = { box, size: [canvas.width, canvas.height], ...values };
    for (const [key, value] of Object.entries(all)) {
      const list = [value].flat();
      if (places[key]) gl[`uniform${list.length}fv`](places[key], list);
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /**
   * Draws the painting. `picture` is where it is on the canvas, in CSS pixels,
   * and `ratio` how many dots each has. `sun`, `dusk` and `glow` are its light,
   * `drawn` is how much of the lines is there, and `letter` how far one has
   * flown. Returns where the star is.
   */
  function render({ picture, ratio, time, words, sun, dusk, glow, drawn, pointer, letter, ripple }) {
    const frame = picture.map((side) => side * ratio);
    const [left, top, width, height] = frame;
    const scene = compose(width, height, words);
    /** The nearer a layer is, the more it moves with the pointer, and rises at the start. */
    const place = ([x, y], depth) => [
      left + x + pointer[0] * depth * width,
      top + y + pointer[1] * depth * height * 0.6 + (1 - drawn) * depth * height * 9,
    ];
    const star = place(scene.star, 0.004);
    const night = mix(1, 0.16, dusk);
    const daylight = [sun * night, sun * night, sun * mix(1, 0.4, dusk)];

    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.scissor(left, canvas.height - top - height, Math.ceil(width), Math.ceil(height));
    gl.enable(gl.SCISSOR_TEST);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    // The sky fills the picture and keeps its horizon at the lower edge.
    const cover = Math.max(width / SKY[0], height / SKY[1]);
    const [wide, tall] = [width / SKY[0] / cover, height / SKY[1] / cover];
    const sky = {
      crop: [(1 - wide) * 0.72, 1 - tall, wide, tall],
      star: [star[0] - left, star[1] - top, height * 0.6],
      pixels: [width, height],
    };
    draw("SKY", frame, { time, dusk, glow, ...sky }, { day: "sky-day", night: "sky-night" });

    // The lines go on over the wall around the picture.
    gl.disable(gl.SCISSOR_TEST);
    const canvasSize = [canvas.width, canvas.height];
    const point = Math.max(1, ratio);
    const lines = { frame, star, unit: scene.ring, point, pixels: canvasSize, drawn, ripple, words };
    draw("LINES", [0, 0, ...canvasSize], lines);
    gl.enable(gl.SCISSOR_TEST);

    const layer = (name, point, at, shine) => {
      const box = boxOf(AREA[name], scene[name], point, at);
      const light = { time, sun: daylight, glow: glow * shine };
      draw("LAYER", box, light, { day: `${name}-day`, star: `${name}-star` });
    };
    layer("mercury", STAR, star, mix(0.5, 0.9, dusk));
    const back = place([width / 2, scene.heads + scene.back * 0.1], 0.009);
    const front = place([width / 2, scene.heads], 0.017);
    layer("back", [0, HEAD], back, mix(0.35, 1, dusk));
    if (letter !== null) {
      const phone = [PHONE[0], HEAD - PHONE[1]].map((side) => side * scene.front);
      drawLetter(letter, [front[0] + phone[0], front[1] + phone[1]], star, scene.mercury);
    }
    layer("front", [0, HEAD], front, mix(0.35, 1, dusk));

    gl.blendFunc(gl.ONE, gl.ONE);
    const reach = scene.mercury * 3.4;
    const flare = [star[0] - reach, star[1] - reach, 2 * reach, 2 * reach];
    draw("FLARE", flare, { time, glow, core: mix(0.25, 1, dusk) });
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    draw("VARNISH", frame, { time, dusk, pixels: [width, height] });
    return star.map((side) => side / ratio);
  }

  /** A letter on its way from her phone to his hand, turning over in the air. */
  function drawLetter(part, from, to, metre) {
    const along = smooth(part);
    const bend = [mix(from[0], to[0], 0.18) - metre * 1.1, mix(from[1], to[1], 0.62)];
    const [x, y] = [0, 1].map((axis) =>
      mix(mix(from[axis], bend[axis], along), mix(bend[axis], to[axis], along), along),
    );
    const turn = Math.cos(part * 5 * Math.PI);
    const width = metre * mix(0.3, 0.62, limit(part * 4)) * (0.75 + 0.25 * Math.sin(part * 10.7));
    const height = metre * mix(0.3, 0.62, limit(part * 4)) * LETTER_SHAPE * Math.abs(turn);
    draw(
      "LETTER",
      [x - width / 2, y - height / 2, width, height],
      { light: mix(0.72, 1.12, (turn + 1) / 2), fade: limit(part * 9) * limit((1 - part) * 12) },
      { paper: "letter" },
    );
  }

  return { render, refine };
}

async function load(url) {
  const image = new Image();
  image.src = url;
  await image.decode();
  return image;
}

function texture(gl, image) {
  const id = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, id);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return id;
}

function program(gl, vertex, fragment) {
  const id = gl.createProgram();
  for (const [kind, code] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ]) {
    const shader = gl.createShader(kind);
    gl.shaderSource(shader, code);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(shader));
    }
    gl.attachShader(id, shader);
  }
  gl.bindAttribLocation(id, 0, "corner");
  gl.linkProgram(id);
  const count = gl.getProgramParameter(id, gl.ACTIVE_UNIFORMS);
  const names = Array.from({ length: count }, (_, index) => gl.getActiveUniform(id, index).name);
  const places = Object.fromEntries(names.map((name) => [name, gl.getUniformLocation(id, name)]));
  return { id, places };
}
