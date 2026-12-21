// The share poster: a 1080 x 1920 picture of the recap, drawn on a canvas.
// It only ever draws the recap page. Pages that quote your prompts never reach it.

import { RAMPS, paintArt } from '/field.js';

const W = 1080;
const H = 1920;
const GROUND = '#171717';
const WHITE = '#ffffff';
const SOFT = { ember: '#ffb899', acid: '#e3f9a0', violet: '#d9ccff' };
const DISPLAY = "Archivo, 'Helvetica Neue', Arial, sans-serif";
const TEXT = "Figtree, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";

const display = (weight, stretch, size) => `${weight} ${stretch} ${size}px ${DISPLAY}`;
const text = (weight, size) => `${weight} ${size}px ${TEXT}`;

/** Wait for the faces the poster uses, but never for long. */
function faces() {
  const wanted = [display(900, 'extra-condensed', 100), display(900, 'condensed', 90), display(800, 'semi-expanded', 40), text(500, 28), text(600, 30), text(700, 26)];
  const loaded = Promise.all(wanted.map((font) => document.fonts.load(font).catch(() => null)));
  return Promise.race([loaded, new Promise((resolve) => setTimeout(resolve, 2500))]);
}

/** Cut `value` with an ellipsis so it fits `width` in the current font. */
function clip(context, value, width) {
  let out = String(value);
  if (context.measureText(out).width <= width) return out;
  while (out.length > 1 && context.measureText(`${out}…`).width > width) out = out.slice(0, -1);
  return `${out.trimEnd()}…`;
}

/** Break `value` into lines no wider than `width`. */
function wrap(context, value, width) {
  const lines = [];
  let line = '';
  for (const word of String(value).split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (line && context.measureText(next).width > width) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

function arch(context, x, y, w, h, top, bottom) {
  context.beginPath();
  context.moveTo(x, y + top);
  context.arcTo(x, y, x + top, y, top);
  context.lineTo(x + w - top, y);
  context.arcTo(x + w, y, x + w, y + top, top);
  context.lineTo(x + w, y + h - bottom);
  context.arcTo(x + w, y + h, x + w - bottom, y + h, bottom);
  context.lineTo(x + bottom, y + h);
  context.arcTo(x, y + h, x, y + h - bottom, bottom);
  context.closePath();
}

export async function drawPoster(canvas, page, { theme = 'acid', art = 'arcs', demo = false } = {}) {
  await faces();
  canvas.width = W;
  canvas.height = H;
  const c = canvas.getContext('2d');
  const key = (RAMPS[theme] || RAMPS.acid)[5];
  const soft = SOFT[theme] || SOFT.acid;

  c.fillStyle = GROUND;
  c.fillRect(0, 0, W, H);
  c.textBaseline = 'alphabetic';

  // Masthead
  c.fillStyle = WHITE;
  c.font = display(800, 'semi-expanded', 36);
  c.textAlign = 'left';
  c.fillText('CuckCode Wrapped', 80, 122);
  c.textAlign = 'right';
  c.fillText(String(page.edition), 1000, 122);

  // The card's arch, with the four letters in a disc of ground
  c.save();
  arch(c, 80, 176, 920, 520, 260, 36);
  c.clip();
  paintArt(c, 80, 176, 920, 520, theme, art);
  c.restore();
  c.beginPath();
  c.arc(540, 436, 182, 0, Math.PI * 2);
  c.fillStyle = GROUND;
  c.fill();
  c.fillStyle = key;
  c.textAlign = 'center';
  let codeSize = 204;
  do {
    codeSize -= 6;
    c.font = display(900, 'extra-condensed', codeSize);
  } while (c.measureText(page.code).width > 296 && codeSize > 90);
  const code = c.measureText(page.code);
  c.fillText(page.code, 540, 436 + (code.actualBoundingBoxAscent - code.actualBoundingBoxDescent) / 2);

  // Who you are
  let size = 150;
  let lines;
  do {
    c.font = display(900, 'extra-condensed', size);
    lines = wrap(c, page.name, 920);
    size -= 10;
  } while ((lines.length > 2 || lines.some((line) => c.measureText(line).width > 920)) && size >= 80);
  size += 10;
  const leading = size * 0.94;
  const first = lines.length > 1 ? 842 : 842 + leading / 2;
  lines.slice(0, 2).forEach((line, n) => c.fillText(line, 540, first + n * leading));

  // Two short lists
  const column = (title, names, x) => {
    if (!names?.length) return;
    c.textAlign = 'left';
    c.fillStyle = soft;
    c.font = text(600, 30);
    c.fillText(title, x, 1118);
    names.slice(0, 5).forEach((name, n) => {
      const y = 1190 + n * 64;
      c.fillStyle = soft;
      c.font = text(500, 30);
      c.fillText(String(n + 1), x, y);
      c.fillStyle = key;
      c.font = display(800, 'semi-expanded', 38);
      c.fillText(clip(c, name, 382), x + 46, y);
    });
  };
  column('Top models', page.models, 80);
  column('Top projects', page.projects, 572);

  // Three figures
  (page.figures || []).slice(0, 3).forEach((figure, n) => {
    const x = 80 + n * 316;
    c.textAlign = 'left';
    c.fillStyle = key;
    let px = 96;
    do {
      c.font = display(900, 'condensed', px);
      px -= 4;
    } while (c.measureText(figure.value).width > 290 && px > 40);
    c.fillText(figure.value, x, 1616);
    c.fillStyle = soft;
    c.font = text(500, 28);
    c.fillText(figure.label, x, 1664);
  });

  // Where it came from
  c.fillStyle = WHITE;
  c.font = text(500, 28);
  c.textAlign = 'left';
  c.fillText(page.repo || '', 80, 1810);
  if (demo) {
    c.font = text(700, 26);
    const label = 'Sample data';
    const width = c.measureText(label).width + 36;
    arch(c, 1000 - width, 1772, width, 54, 10, 10);
    c.fillStyle = WHITE;
    c.fill();
    c.fillStyle = GROUND;
    c.fillText(label, 1000 - width + 18, 1809);
  }
}

/** Draw the poster off screen and hand it to the browser as a PNG download. */
export async function savePoster(page, options) {
  const canvas = document.createElement('canvas');
  await drawPoster(canvas, page, options);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('This browser would not make the image.');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `cuckcode-wrapped-${String(page.edition).replace(/[^\w-]+/g, '') || 'poster'}.png`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 4000);
}
