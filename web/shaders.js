// The programs that draw the painting, layer by layer. Colours are mixed as light
// adds up, so the pictures are squared first and the result is rooted again.

const RINGS = 9;

export const VERTEX = `#version 300 es
in vec2 corner;
uniform vec4 box;
uniform vec2 size;
out vec2 uv;
void main() {
  uv = corner;
  vec2 place = (box.xy + corner * box.zw) / size * 2.0 - 1.0;
  gl_Position = vec4(place.x, -place.y, 0, 1);
}`;

const TOOLS = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 color;
uniform float time;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x),
             mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
vec3 bright(vec3 c) { return c * c; }
vec3 back(vec3 c) { return sqrt(c); }
`;

export const SKY = `${TOOLS}
uniform sampler2D day, night;
uniform float dusk, glow;
uniform vec4 crop;
uniform vec3 star; // where the letter is, and how far its light reaches
uniform vec2 pixels;
vec3 sky(vec2 p) {
  return mix(bright(texture(day, p).rgb), bright(texture(night, p).rgb), dusk);
}
void main() {
  vec2 p = crop.xy + uv * crop.zw;
  // The clouds drift for ever: two copies move and fade into each other.
  float a = fract(time * 0.008), b = fract(a + 0.5);
  vec2 way = vec2(0.045, 0.0) * smoothstep(0.35, 0.95, p.y);
  vec3 c = mix(sky(p - way * (a - 0.5)), sky(p - way * (b - 0.5)), abs(2.0 * a - 1.0));
  float far = distance(uv * pixels, star.xy) / star.z;
  float beat = 1.0 + 0.06 * sin(time * 1.7) + 0.05 * noise(vec2(time * 2.0, 3.0));
  c += vec3(1.0, 0.66, 0.34) * (0.42 * exp(-far * 4.2) + 0.10 * exp(-far * 1.5)) * glow * beat;
  color = vec4(back(c), 1);
}`;

export const LAYER = `${TOOLS}
uniform sampler2D day, star;
uniform vec3 sun;
uniform float glow;
void main() {
  // Wet paint: the strokes breathe a little.
  vec2 grain = vec2(noise(uv * vec2(16, 34) + time * 0.22), noise(uv * vec2(18, 30) - time * 0.19));
  vec2 p = uv + (grain - 0.5) * 0.0013;
  vec4 lit = texture(day, p);
  vec3 c = bright(lit.rgb / max(lit.a, 0.004)) * sun;
  c += bright(texture(star, p).rgb) * glow;
  color = vec4(back(c) * lit.a, lit.a);
}`;

/** Rings around the letter, two axes through it, and what travels on them. */
export const LINES = `${TOOLS}
uniform vec4 frame;
uniform vec2 pixels, star, ripple;
uniform float unit, point, drawn, words;
float line(float away) { return clamp(1.0 - abs(away) / point, 0.0, 1.0); }
float node(vec2 p, vec2 at) {
  vec2 d = abs(p - at) - 2.0 * point;
  return 1.0 - clamp(max(d.x, d.y) / (0.6 * point), 0.0, 1.0);
}
void main() {
  vec2 p = uv * pixels - star;
  float r = length(p), turn = atan(p.y, p.x) / ${2 * Math.PI} + 0.5, a = 0.0;
  for (int i = 1; i <= ${RINGS}; i++) {
    float k = float(i), radius = unit * k;
    float shown = clamp(drawn * 1.9 - k * 0.1, 0.0, 1.0);
    float swept = step(fract(turn + 0.17 * k), shown);
    a += line(r - radius) * swept * 0.34;
    if (i % 2 == 1) {
      // Points where a ring crosses the axes, as on a drawing.
      float nodes = node(vec2(abs(p.x), p.y), vec2(radius, 0)) + node(p, vec2(0, radius));
      a += nodes * step(0.999, shown);
    }
  }
  float reach = drawn * max(pixels.x, pixels.y);
  a += (line(p.x) * step(abs(p.y), reach) + line(p.y) * step(abs(p.x), reach)) * 0.3;
  // A ring that runs outwards when a letter has arrived.
  float wave = ripple.x * unit * float(${RINGS});
  a += (1.0 - ripple.x) * exp(-abs(r - wave) / (4.0 * point)) * 0.8 * ripple.y;
  // In the gallery they stay in their frame, and leave the wall to the words.
  vec2 in_x = step(vec2(frame.x, -frame.x - frame.z), vec2(1, -1) * uv.x * pixels.x);
  vec2 in_y = step(vec2(frame.y, -frame.y - frame.w), vec2(1, -1) * uv.y * pixels.y);
  float inside = in_x.x * in_x.y * in_y.x * in_y.y;
  a = min(a, 1.0) * mix(smoothstep(0.0, 0.5, words), mix(0.6, 1.0, words), inside);
  color = vec4(a);
}`;

export const FLARE = `${TOOLS}
uniform float glow, core;
/** Four rays, this thin and this short. */
float fourRays(vec2 p, float thin, float brief) {
  p = abs(p);
  return exp(-p.x * thin - p.y * brief) + exp(-p.y * thin - p.x * brief);
}
void main() {
  vec2 p = (uv - 0.5) * 2.0;
  float turn = 0.06 * sin(time * 0.35);
  p = mat2(cos(turn), -sin(turn), sin(turn), cos(turn)) * p;
  float r = length(p);
  vec2 q = vec2(p.x + p.y, p.x - p.y) * 0.7071;
  float rays = fourRays(p, 60.0, 3.6) + 0.32 * fourRays(q, 80.0, 9.0);
  float twinkle = 0.9 + 0.16 * noise(vec2(time * 3.0, 1.0)) - 0.06 * sin(time * 2.1);
  float light = rays * 0.9 + exp(-r * 13.0) * 0.55 * core + exp(-r * 4.6) * 0.10;
  light *= smoothstep(1.0, 0.55, r) * glow * twinkle;
  color = vec4(vec3(1.0, 0.86, 0.62) * light, 0);
}`;

export const LETTER = `${TOOLS}
uniform sampler2D paper;
uniform float light, fade;
void main() {
  vec4 c = texture(paper, uv);
  color = vec4(c.rgb * light, c.a) * fade;
}`;

/** Darker corners and the grain of the canvas. */
export const VARNISH = `${TOOLS}
uniform vec2 pixels;
uniform float dusk;
void main() {
  vec2 p = uv - 0.5;
  float edge = smoothstep(0.42, 0.95, length(p * vec2(1.05, 1.15)));
  float grain = (hash(uv * pixels + fract(time)) - 0.5) * 0.035;
  color = vec4(0, 0, 0, edge * mix(0.34, 0.5, dusk) + max(grain, 0.0));
  if (grain < 0.0) color.rgb += -grain * 0.8;
}`;
