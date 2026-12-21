// CuckCode Wrapped, the page. It asks the local server for a scan, then plays
// the result as a story: one page at a time, pushed vertically, and it never
// moves on by itself.

import { Field, grain } from '/field.js';
import { drawPoster, savePoster } from '/share.js';

const $ = (id) => document.getElementById(id);
const frame = $('frame');
const pagesEl = $('pages');
const controls = $('controls');
const timer = $('timer');
const overlay = $('overlay');
const fieldEl = $('field');

const params = new URLSearchParams(location.search);
const still = params.get('still') === '1' || matchMedia('(prefers-reduced-motion: reduce)').matches;
const PUSH = 400;

let demo = params.get('demo') === '1';
let payload = null;
let pages = [];
let index = -1;
let current = null; // { el, page }
let moving = false;
let stream = null;
let scale = 1;
const timers = new Set();

const field = new Field(fieldEl);

// Sizes are measured, so the first page waits (briefly) for the type.
const faces = ['900 31px Archivo', '450 24px Archivo', '400 16px Figtree', '600 16px Figtree'].map((font) => document.fonts.load(font).catch(() => null));
const ready = Promise.race([Promise.all(faces), new Promise((resolve) => setTimeout(resolve, 2500))]);

// ---------------------------------------------------------------- helpers

/** Run `fn` later, unless the page changes first. */
function after(ms, fn) {
  const id = setTimeout(() => {
    timers.delete(id);
    fn();
  }, ms);
  timers.add(id);
}

function clearTimers() {
  for (const id of timers) clearTimeout(id);
  timers.clear();
}

function add(parent, tag, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  parent.append(node);
  return node;
}

function addText(parent, tag, className, value) {
  const node = add(parent, tag, className);
  node.textContent = value ?? '';
  return node;
}

const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** Everything on a page is data, so it is escaped; only **bold** survives. */
const rich = (value) => escape(value).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
const plain = (value) => String(value ?? '').replace(/\*\*/g, '');

function addRich(parent, tag, className, value) {
  const node = add(parent, tag, className);
  node.innerHTML = rich(value);
  return node;
}

/** Step a single line's type size down until it fits its box. */
function shrink(node, min) {
  let size = parseFloat(getComputedStyle(node).fontSize);
  while (node.scrollWidth > node.clientWidth + 0.5 && size > min) {
    size -= 1;
    node.style.fontSize = `${size}px`;
  }
}

/** cubic-bezier(x1, y1, x2, y2) as a function of time. */
function bezier(x1, y1, x2, y2) {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  return (x) => {
    let t = x;
    for (let pass = 0; pass < 6; pass++) {
      const slope = (3 * ax * t + 2 * bx) * t + cx;
      if (Math.abs(slope) < 1e-6) break;
      t -= (((ax * t + bx) * t + cx) * t - x) / slope;
    }
    t = Math.min(1, Math.max(0, t));
    return ((ay * t + by) * t + cy) * t;
  };
}

function layout() {
  const small = innerWidth <= 560 || innerHeight <= 700;
  scale = Math.min((innerWidth - (small ? 0 : 32)) / 402, (innerHeight - (small ? 0 : 84)) / 874, 1.3);
  frame.style.setProperty('--scale', scale.toFixed(4));
  frame.style.setProperty('--radius', small ? '0px' : '28px');
}

// ---------------------------------------------------------------- controls

/** Show the timer line for `ms`, then bring the controls in. */
function runTimer(ms) {
  timer.style.setProperty('--t', `${ms}ms`);
  timer.classList.add('running');
  after(ms + 700, () => {
    timer.classList.add('done');
    after(110, arrive);
  });
}

function arrive() {
  controls.classList.add('arrived');
}

function resetControls(page) {
  const last = index === pages.length - 1;
  controls.classList.remove('arrived');
  timer.classList.remove('running', 'done');
  void timer.offsetWidth; // restart the line's animation
  $('back').hidden = index === 0;
  $('save').hidden = page.template !== 'recap';
  $('save-label').textContent = 'Save image';
  $('next-label').textContent = last ? 'Start over' : 'Next';
  $('next-icon').toggleAttribute('hidden', last);
  $('again-icon').toggleAttribute('hidden', !last);
}

function paintChapters() {
  const bar = $('chapters');
  const total = Math.max(...pages.map((page) => page.chapter)) + 1;
  while (bar.children.length < total) add(add(bar, 'i'), 'b');
  while (bar.children.length > total) bar.lastChild.remove();
  [...bar.children].forEach((segment, chapter) => {
    const mine = pages.map((page, n) => (page.chapter === chapter ? n : -1)).filter((n) => n >= 0);
    const passed = mine.filter((n) => n <= index).length;
    segment.firstChild.style.setProperty('--p', mine.length ? passed / mine.length : 0);
  });
}

const GAIN = { list: 0.3, card: 0.3, recap: 0.24 };

function paintField(page) {
  const gain = GAIN[page.template] ?? (page.viz ? 0.6 : 1);
  if (still || !current) return field.set(page.theme, page.art, gain);
  fieldEl.classList.add('swap');
  setTimeout(() => {
    field.set(page.theme, page.art, gain);
    fieldEl.classList.remove('swap');
  }, 150);
}

// ---------------------------------------------------------------- templates
// Each one fills `el` and returns a function to run once the page is on screen.

const TEMPLATES = {
  teaser(page, el) {
    const big = addText(el, 'h1', 'big rise far', page.big);
    if (page.small) addText(el, 'p', 'small fade', page.small);
    return () => {
      shrink(big, 36); // one long word can be wider than the frame
      if (still) arrive();
      else runTimer(2400);
    };
  },

  count(page, el) {
    const praise = add(el, 'p', 'praise');
    const figure = add(el, 'p', 'figure');
    addRich(el, 'h1', 'head', page.head);
    addRich(el, 'p', 'body', page.body);
    const final = Math.round(page.value);
    const show = (value) => {
      figure.textContent = value.toLocaleString('en-US');
      let label = '';
      for (const stage of page.stages || []) if (value >= stage.at) label = stage.label;
      praise.textContent = label;
    };
    return () => {
      show(final);
      shrink(figure, 40);
      if (still) {
        el.classList.add('told');
        return arrive();
      }
      show(0);
      const ease = bezier(0.45, 0, 0.4, 1);
      after(480, () => {
        const began = performance.now();
        const tick = (now) => {
          if (current?.el !== el) return;
          const t = Math.min(1, (now - began) / 1950);
          show(Math.round(final * ease(t)));
          if (t < 1) return requestAnimationFrame(tick);
          el.classList.add('told');
          after(1600, arrive);
        };
        requestAnimationFrame(tick);
      });
    };
  },

  stat(page, el) {
    addRich(el, 'h1', 'head rise', page.head);
    if (page.body) addRich(el, 'p', 'body fade', page.body);
    if (page.viz?.kind === 'split') {
      const split = add(el, 'div', 'split fade');
      const bar = add(split, 'div', 'bar');
      const legend = add(split, 'p', 'legend');
      for (const part of page.viz.parts.slice(0, 4)) {
        add(bar, 'i').style.setProperty('--w', Math.max(0.004, part.share));
        const entry = add(legend, 'span');
        add(entry, 'i');
        entry.append(`${part.label} ${part.share < 0.01 && part.share > 0 ? 'under 1' : Math.round(part.share * 100)}%`);
      }
    }
    if (page.viz?.kind === 'hours') {
      const hours = add(el, 'div', 'hours fade');
      hours.setAttribute('role', 'img');
      hours.setAttribute('aria-label', 'Prompts by hour of the day');
      const bars = add(hours, 'div', 'bars');
      const most = Math.max(1, ...page.viz.hours);
      page.viz.hours.forEach((n, hour) => {
        const bar = add(bars, 'i', hour === page.viz.peak ? 'peak' : '');
        bar.style.setProperty('--h', `${(n / most) * 100}%`);
        bar.style.setProperty('--n', hour);
      });
      const axis = add(hours, 'p', 'axis');
      for (const label of ['12am', '6am', '12pm', '6pm', '12am']) addText(axis, 'span', '', label);
    }
    if (page.viz?.kind === 'year') {
      const year = add(el, 'div', 'year');
      year.setAttribute('role', 'img');
      year.setAttribute('aria-label', `Calendar of the year. ${page.viz.active} active days, brighter for more tokens`);
      page.viz.months.forEach((days, month) => {
        const row = add(year, 'div', 'month');
        row.style.setProperty('--n', month);
        addText(row, 'span', '', month % 3 ? '' : ['Jan', 'Apr', 'Jul', 'Oct'][month / 3]);
        for (const level of days) add(row, 'i', `l${level}`);
      });
    }
    if (page.note) addText(el, 'p', 'note fade', page.note);
    const words = plain(`${page.head} ${page.body || ''}`).split(/\s+/).length;
    return () => (still ? arrive() : runTimer(Math.min(7200, Math.max(3200, words * 190))));
  },

  list(page, el) {
    addText(el, 'h1', 'title rise', page.title);
    const rows = page.rows.slice(0, 5).map((row, n) => {
      const button = add(add(rowsEl(el), 'li'), 'button', 'row rise');
      button.type = 'button';
      button.style.setProperty('--d', `${(n + 1) * 100}ms`);
      addText(button, 'span', 'rank', String(n + 1));
      addText(button, 'span', 'name', row.name);
      addText(button, 'span', 'value', row.value);
      addText(button, 'span', 'hint', row.hint);
      const bars = add(button, 'span', 'eq');
      bars.setAttribute('aria-hidden', 'true');
      for (let bar = 0; bar < 3; bar++) add(bars, 'b');
      return button;
    });
    let touring = true;
    const activate = (which) =>
      rows.forEach((row, n) => {
        row.classList.toggle('active', n === which);
        row.setAttribute('aria-pressed', String(n === which));
      });
    rows.forEach((row, n) =>
      row.addEventListener('click', () => {
        touring = false;
        activate(n);
      }),
    );
    return () => {
      for (const row of rows) shrink(row.querySelector('.name'), 17);
      if (still) {
        activate(0);
        return arrive();
      }
      // The one staged moment: each row takes a turn in white, then the first keeps it.
      const opening = 900 + rows.length * 100;
      const beat = 1900;
      rows.forEach((_, n) => after(opening + n * beat, () => touring && activate(n)));
      after(opening + rows.length * beat, () => touring && activate(0));
      runTimer(opening + rows.length * beat - 700);
    };
  },

  card(page, el) {
    const button = add(add(el, 'div', 'cardwrap rise far'), 'button', 'card');
    button.type = 'button';
    button.setAttribute('aria-pressed', 'false');
    button.setAttribute('aria-label', `${page.code}, ${page.name}. Turn the card over`);
    const front = add(button, 'span', 'face front');
    addText(add(front, 'span', 'portrait'), 'span', 'code', page.code);
    const lockup = add(front, 'span', 'lockup');
    addText(lockup, 'b', '', page.edition);
    addText(lockup, 'i', '', 'Wrapped');
    addText(front, 'span', 'cardname', page.name);
    addText(front, 'span', 'cardline', page.line);
    const back = add(button, 'span', 'face back');
    addText(back, 'span', 'code', page.code);
    const traits = add(back, 'span', 'traits');
    for (const trait of page.traits) {
      const row = add(traits, 'span', 'trait');
      addText(row, 'span', 'letter', trait.letter);
      addText(row, 'span', 'word', trait.word);
      addText(row, 'span', 'proof', trait.proof);
    }
    addText(back, 'span', 'taste', page.taste);
    addText(el, 'p', 'turn fade', 'Tap the card to turn it over');
    button.addEventListener('click', () => button.setAttribute('aria-pressed', String(button.getAttribute('aria-pressed') !== 'true')));
    return () => {
      shrink(front.querySelector('.code'), 48);
      if (still) arrive();
      else runTimer(3600);
    };
  },

  recap(page, el) {
    const canvas = add(el, 'canvas', 'poster rise');
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', `Your ${page.edition} poster. ${page.code}, ${page.name}.`);
    addText(el, 'p', 'sign fade', page.sign);
    drawPoster(canvas, page, posterOptions(page));
    return () => (still ? arrive() : after(1500, arrive));
  },
};

function rowsEl(el) {
  return el.querySelector('.rows') || add(el, 'ol', 'rows');
}

const posterOptions = (page) => ({ theme: page.theme, art: page.art, demo: Boolean(payload?.meta.demo) });

/** What a screen reader hears when a page arrives. */
function spoken(page) {
  if (page.template === 'teaser') return `${page.big} ${page.small || ''}`;
  if (page.template === 'list') return `${page.title}. ${page.rows.map((row, n) => `${n + 1}, ${row.name}, ${row.value}`).join('. ')}`;
  if (page.template === 'card') return `${page.code}. ${page.name}. ${page.line} ${page.traits.map((trait) => `${trait.word}: ${trait.proof}`).join('. ')}. ${page.taste}`;
  if (page.template === 'recap') return `${page.code}, ${page.name}. ${page.sign}`;
  return plain(`${page.head} ${page.body || ''} ${page.note || ''}`);
}

// ---------------------------------------------------------------- moving

function go(to, direction = 1) {
  if (moving || !pages.length || to < 0 || to >= pages.length || to === index) return;
  clearTimers();
  const page = pages[to];
  const el = document.createElement('section');
  el.className = `page ${page.template === 'card' ? 'cardpage' : page.template}`;
  el.dataset.theme = page.theme;
  const begin = (TEMPLATES[page.template] || TEMPLATES.stat)(page, el);
  const previous = current;

  paintField(page);
  pagesEl.append(el);
  current = { el, page };
  index = to;
  frame.dataset.theme = page.theme;
  resetControls(page);
  paintChapters();

  if (previous && !still) {
    moving = true;
    previous.el.classList.add(direction > 0 ? 'out-up' : 'out-down');
    el.classList.add(direction > 0 ? 'in-up' : 'in-down');
    setTimeout(() => {
      previous.el.remove();
      el.classList.remove('in-up', 'in-down');
      moving = false;
    }, PUSH);
  } else previous?.el.remove();

  begin();
  $('announce').textContent = spoken(page);
}

const next = () => go(index + 1, 1);
const back = () => go(index - 1, -1);

// ---------------------------------------------------------------- scanning

function cover({ title, step, busy = false, actions = false }) {
  clearTimers();
  frame.classList.add('covered');
  overlay.hidden = false;
  $('overlay-title').textContent = title;
  $('overlay-step').textContent = step;
  $('overlay-meter').hidden = !busy;
  $('overlay-bar').style.setProperty('--p', 0.04);
  $('overlay-actions').hidden = !actions;
  $('rescan').classList.toggle('busy', busy);
  $('rescan').disabled = busy;
}

/** Ask for the story. The server replays its last scan unless `fresh` asks it to read everything again. */
function scan(fresh = false) {
  if (stream) return;
  const began = Date.now();
  let working = false;
  cover({ title: payload ? 'Rescanning your machine' : 'Scanning your machine', step: 'Looking for coding agents', busy: true });
  const finish = (fn) => {
    if (!stream) return;
    stream.close();
    stream = null;
    setTimeout(fn, still || !working ? 0 : Math.max(0, 900 - (Date.now() - began)));
  };
  stream = new EventSource(`/api/scan?${new URLSearchParams({ ...(demo && { demo: 1 }), ...(fresh && { fresh: 1 }) })}`);
  stream.addEventListener('progress', (event) => {
    working = true;
    const { step, done, total } = JSON.parse(event.data);
    $('overlay-step').textContent = total ? `${step}, ${done.toLocaleString('en-US')} of ${total.toLocaleString('en-US')}` : step;
    if (total) $('overlay-bar').style.setProperty('--p', Math.max(0.04, done / total));
  });
  stream.addEventListener('done', (event) => finish(() => ready.then(() => load(JSON.parse(event.data)))));
  stream.addEventListener('failed', (event) => finish(() => fail(JSON.parse(event.data).message)));
  stream.onerror = () => finish(() => fail('The local server stopped answering. Start it again, then reload this page.'));
}

function fail(message) {
  cover({ title: 'The scan fell over', step: message || 'No reason was given.', actions: true });
}

function load(next) {
  payload = next;
  pages = next.pages || [];
  const forced = Boolean(next.meta.forced);
  demo = Boolean(next.meta.demo);
  document.title = `CuckCode Wrapped ${next.edition || ''}`.trim();
  $('sample').hidden = !demo;
  $('rescan-label').textContent = demo && !forced ? 'Use my data' : 'Rescan';
  $('rescan').classList.remove('busy');
  $('rescan').disabled = false;
  pagesEl.replaceChildren();
  current = null;
  index = -1;
  moving = false;

  if (!pages.length) {
    const places = next.meta.sources.map((source) => source.name);
    const period = next.meta.label === 'all' ? 'any year' : next.meta.label;
    return cover({
      title: 'Nothing to watch yet',
      step: `No sessions from ${period} in the ${places.length} places we looked: ${places.join(', ')}. Use one for a while, then scan again.`,
      actions: true,
    });
  }
  overlay.hidden = true;
  frame.classList.remove('covered');
  // ?page=7 opens on the seventh page, which is how the README pictures are taken.
  const wanted = Number(params.get('page')) - 1;
  go(Number.isInteger(wanted) && wanted > 0 && wanted < pages.length ? wanted : 0);
}

function useDemo(on) {
  demo = on;
  history.replaceState(null, '', on ? '?demo=1' : location.pathname);
  scan();
}

// ---------------------------------------------------------------- input

let pressY = null;
let swiped = false;

frame.addEventListener('pointerdown', (event) => {
  pressY = event.clientY;
  swiped = false;
});

frame.addEventListener('pointerup', (event) => {
  if (pressY === null || !overlay.hidden) return;
  const travelled = event.clientY - pressY;
  pressY = null;
  if (Math.abs(travelled) < 48 * scale) return;
  swiped = true;
  if (travelled < 0) next();
  else back();
});

frame.addEventListener('click', (event) => {
  if (!overlay.hidden || swiped || event.target.closest('button')) return;
  const box = frame.getBoundingClientRect();
  if ((event.clientX - box.left) / box.width < 0.28) back();
  else next();
});

$('next').addEventListener('click', () => (index === pages.length - 1 ? go(0, -1) : next()));
$('back').addEventListener('click', back);
$('retry').addEventListener('click', () => scan(true));
$('sample-button').addEventListener('click', () => useDemo(true));
$('rescan').addEventListener('click', () => (demo && !payload?.meta.forced ? useDemo(false) : scan(true)));

$('save').addEventListener('click', async () => {
  const label = $('save-label');
  try {
    await savePoster(current.page, posterOptions(current.page));
    label.textContent = 'Saved';
  } catch {
    label.textContent = 'Could not save';
  }
  setTimeout(() => (label.textContent = 'Save image'), 1800);
});

addEventListener('keydown', (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const key = event.key;
  if (key === 'r' || key === 'R') return scan(true);
  if (!overlay.hidden) return;
  if (key === 'ArrowRight' || key === 'ArrowDown' || key === 'PageDown') next();
  else if (key === 'ArrowLeft' || key === 'ArrowUp' || key === 'PageUp') back();
  else if ((key === ' ' || key === 'Enter') && !event.target.closest?.('button')) next();
  else if (key === 'Home') go(0, -1);
  else if (key === 'End') go(pages.length - 1, 1);
  else return;
  event.preventDefault();
});

// One page per wheel gesture, however long the trackpad keeps coasting.
let lastWheel = 0;
let rolled = 0;
let turned = false;
addEventListener(
  'wheel',
  (event) => {
    const now = Date.now();
    if (now - lastWheel > 220) {
      rolled = 0;
      turned = false;
    }
    lastWheel = now;
    rolled += event.deltaY;
    if (turned || !overlay.hidden || Math.abs(rolled) < 60) return;
    turned = true;
    if (rolled > 0) next();
    else back();
  },
  { passive: true },
);

addEventListener('resize', layout);

// ---------------------------------------------------------------- start

layout();
frame.classList.toggle('still', still);
field.set('ember', 'rings');
field.run(still);
grain($('grain'), still);

scan();
