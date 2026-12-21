// Background art. A tiny canvas holds a field of intensities; each one is
// looked up in the chapter's colour ramp, and CSS scales and softens the result.
// The top bar, the middle of the frame and the controls are kept dark so the
// words always sit on the ground.

export const RAMPS = {
  ember: ['#171717', '#2A1410', '#571C10', '#8F2A12', '#CC4118', '#FF6A3D', '#FF9A6B', '#FFD3B0'],
  acid: ['#171717', '#1A2110', '#2D3F12', '#4B6A14', '#7CA516', '#C6F135', '#DDF97A', '#F2FFC2'],
  violet: ['#171717', '#1B1630', '#2E2260', '#4A389B', '#7459D6', '#B9A2FF', '#D3C4FF', '#EEE7FF'],
};
const STOPS = [0, 0.1, 0.24, 0.38, 0.48, 0.58, 0.72, 0.88];
const W = 100;
const H = 218;

const rgb = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));

/** 256 colours along a ramp, as a flat [r, g, b, ...] table. */
function table(ramp) {
  const colours = ramp.map(rgb);
  const out = new Uint8ClampedArray(256 * 3);
  for (let index = 0; index < 256; index++) {
    const v = index / 255;
    let stop = STOPS.length - 1;
    while (stop > 0 && STOPS[stop] > v) stop--;
    const next = Math.min(stop + 1, STOPS.length - 1);
    const mix = next === stop ? 0 : Math.min(1, (v - STOPS[stop]) / (STOPS[next] - STOPS[stop]));
    for (let channel = 0; channel < 3; channel++) {
      out[index * 3 + channel] = colours[stop][channel] + (colours[next][channel] - colours[stop][channel]) * mix;
    }
  }
  return out;
}

const smooth = (edge0, edge1, x) => {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};

/** How much art is allowed at height y (0 top, 1 bottom). */
const band = (y) =>
  Math.max(smooth(0.055, 0.1, y) * (1 - smooth(0.17, 0.3, y)), smooth(0.66, 0.76, y) * (1 - smooth(0.865, 0.905, y)));

// Each kind maps a point (x in 0..1, y in the same units, so 0..2.18 down the frame) and a time to 0..1.
const KINDS = {
  arcs(x, y, t) {
    const d = Math.hypot(x + 0.15, y - 2.35);
    return 0.5 + 0.5 * Math.sin(d * 13 - t * 0.9);
  },
  rings(x, y, t) {
    const d = Math.hypot(x - 0.5, y + 0.12);
    const far = Math.hypot(x - 0.78, y - 2.32);
    return Math.max(0.5 + 0.5 * Math.sin(d * 17 - t), (0.5 + 0.5 * Math.sin(far * 15 + t * 0.8)) * 0.95);
  },
  blobs(x, y, t) {
    let v = 0;
    const blobs = [
      [0.22 + 0.1 * Math.sin(t * 0.5), 0.14 + 0.05 * Math.cos(t * 0.4), 0.3],
      [0.8 + 0.08 * Math.cos(t * 0.45), 0.3 + 0.06 * Math.sin(t * 0.35), 0.26],
      [0.3 + 0.1 * Math.cos(t * 0.3), 1.98 + 0.06 * Math.sin(t * 0.5), 0.36],
      [0.84 + 0.07 * Math.sin(t * 0.38), 1.82 + 0.05 * Math.cos(t * 0.42), 0.24],
    ];
    for (const [cx, cy, r] of blobs) v += Math.exp(-((x - cx) ** 2 + (y - cy) ** 2) / (r * r));
    return Math.min(1, v);
  },
  fan(x, y, t) {
    const top = y < 1.09;
    const a = top ? Math.atan2(y + 0.35, x - 0.5) : Math.atan2(2.55 - y, x - 0.5);
    return 0.5 + 0.5 * Math.sin(a * 22 + (top ? t : -t) * 0.7);
  },
};

/** Fill `image` (w x h pixels) from a kind, a colour table and an optional mask. */
function render(image, w, h, kind, lookup, time, gain, masked) {
  const data = image.data;
  for (let py = 0; py < h; py++) {
    const mask = masked ? band(py / (h - 1)) : 1;
    for (let px = 0; px < w; px++) {
      const at = (py * w + px) * 4;
      const value = mask > 0.002 ? kind(px / (w - 1), py / (w - 1), time) * mask * gain : 0;
      const index = Math.round(Math.min(1, Math.max(0, value)) * 255) * 3;
      data[at] = lookup[index];
      data[at + 1] = lookup[index + 1];
      data[at + 2] = lookup[index + 2];
      data[at + 3] = 255;
    }
  }
}

export class Field {
  constructor(canvas) {
    canvas.width = W;
    canvas.height = H;
    this.context = canvas.getContext('2d');
    this.image = this.context.createImageData(W, H);
    this.tables = Object.fromEntries(Object.entries(RAMPS).map(([name, ramp]) => [name, table(ramp)]));
    this.theme = 'ember';
    this.kind = 'fan';
    this.gain = 1;
    this.time = 0;
    this.timer = 0;
  }

  /** `gain` below 1 dims the art for pages that put text over the bands. */
  set(theme, kind, gain = 1) {
    this.theme = this.tables[theme] ? theme : 'ember';
    this.kind = KINDS[kind] ? kind : 'arcs';
    this.gain = gain;
    this.draw();
  }

  draw() {
    render(this.image, W, H, KINDS[this.kind], this.tables[this.theme], this.time, this.gain, true);
    this.context.putImageData(this.image, 0, 0);
  }

  /** Drift slowly. With `still`, one frame is drawn and nothing moves. */
  run(still) {
    clearInterval(this.timer);
    this.draw();
    if (still) return;
    this.timer = setInterval(() => {
      if (document.hidden) return;
      this.time += 0.06;
      this.draw();
    }, 83);
  }
}

/** Film grain: monochrome noise, re-rolled twelve times a second. */
export function grain(canvas, still) {
  const w = (canvas.width = 134);
  const h = (canvas.height = 291);
  const context = canvas.getContext('2d');
  const image = context.createImageData(w, h);
  const roll = () => {
    const data = image.data;
    for (let at = 0; at < data.length; at += 4) {
      const v = (Math.random() * 255) | 0;
      data[at] = data[at + 1] = data[at + 2] = v;
      data[at + 3] = 38;
    }
    context.putImageData(image, 0, 0);
  };
  roll();
  if (still) return 0;
  return setInterval(() => {
    if (!document.hidden) roll();
  }, 83);
}

/** Paint a still of the art, unmasked, into a rectangle. The caller clips. */
export function paintArt(context, x, y, width, height, theme, kind, time = 1.4) {
  const w = 120;
  const h = Math.max(2, Math.round((w * height) / width));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const small = canvas.getContext('2d');
  const image = small.createImageData(w, h);
  render(image, w, h, KINDS[kind] || KINDS.arcs, table(RAMPS[theme] || RAMPS.ember), time, 1, false);
  small.putImageData(image, 0, 0);
  context.save();
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  if ('filter' in context) context.filter = `blur(${Math.max(2, Math.round(width / 80))}px)`;
  context.drawImage(canvas, x - width * 0.04, y - height * 0.04, width * 1.08, height * 1.08);
  context.restore();
}
