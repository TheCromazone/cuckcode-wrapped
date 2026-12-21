// The script. Takes the numbers from stats.mjs and decides what gets said
// about them. Pages with nothing to say are left out. `**x**` marks the part
// of a line that is data; the page sets it in the heavy weight.

const THEMES = ['ember', 'acid', 'violet', 'ember', 'acid'];
const WAR_AND_PEACE_TOKENS = 780_000; // about 587,000 words

const int = (n) => Math.round(n).toLocaleString('en-US');
const plural = (n, word, many = `${word}s`) => `${int(n)} ${Math.round(n) === 1 ? word : many}`;
const pct = (fraction) => {
  const value = fraction * 100;
  if (value > 0 && value < 1) return 'under 1%';
  if (value > 99 && value < 100) return 'over 99%';
  return `${Math.round(value)}%`;
};

function scaled(n, units) {
  for (const [size, unit] of units) {
    if (n >= size) {
      const value = n / size;
      return `${value >= 100 ? Math.round(value) : value >= 10 ? value.toFixed(1) : value.toFixed(2)}${unit}`;
    }
  }
  return int(n);
}
/** 1410000000 -> "1.41 billion" */
export const words = (n) => scaled(n, [[1e12, ' trillion'], [1e9, ' billion'], [1e6, ' million']]);
/** 1410000000 -> "1.41B" */
export const short = (n) => scaled(n, [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e4, 'K']]).replace(/\.0+(?=[A-Z])/, '');
export const money = (n) => (n >= 100 ? `$${int(n)}` : `$${n.toFixed(2)}`);
export const bytes = (n) => scaled(n, [[1e12, ' TB'], [1e9, ' GB'], [1e6, ' MB'], [1e3, ' KB']]);

export function duration(ms) {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}
const hoursOf = (ms) => (ms >= 36e5 * 10 ? plural(ms / 36e5, 'hour') : `${(ms / 36e5).toFixed(1)} hours`);
const clock = (hour) => (hour === 0 ? 'midnight' : hour === 12 ? 'noon' : `${hour % 12}${hour < 12 ? 'am' : 'pm'}`);
const dayName = (key) => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
};
const clip = (text, max) => {
  const flat = String(text || '').replace(/\*/g, '').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};

/** Twelve months of days for the calendar: 0 for a quiet day up to 4 for the loudest, and 5 for the peak itself. */
function calendar(year, tokens, peak) {
  const most = tokens[peak];
  return Array.from({ length: 12 }, (_, month) =>
    Array.from({ length: new Date(year, month + 1, 0).getDate() }, (__, day) => {
      const key = `${year}-${String(month + 1).padStart(2, '0')}-${String(day + 1).padStart(2, '0')}`;
      if (key === peak) return 5;
      return tokens[key] > 0 ? Math.max(1, Math.ceil(Math.sqrt(tokens[key] / most) * 4)) : 0; // square root, or one huge day flattens the rest
    }),
  );
}
const list = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

const LADDER = [
  [0, 'A curiosity'],
  [1e6, 'A habit'],
  [1e7, 'A lifestyle'],
  [1e8, 'A dependency'],
  [1e9, 'A utility bill'],
  [1e10, 'An industrial process'],
  [1e11, 'A small data centre'],
];

const TIER_QUIP = {
  flagship: 'The expensive one. Of course.',
  mid: 'Sensible. Almost suspicious.',
  small: 'The cheap one, and proud of it.',
  local: 'Homegrown. It runs warm.',
  other: 'Not on any price list we have. A private arrangement.',
};

const TELL_COPY = {
  fix: ['fix', 'Your whole methodology.'],
  just: ['just', 'As in, just make it work.'],
  still: ['still', 'As in, it is still broken.'],
  again: ['again', 'Because once was not enough.'],
  why: ['why', 'They never really say.'],
  actually: ['actually', 'The sound of a plan changing.'],
  quick: ['quick', 'It was not quick.'],
  simple: ['simple', 'It was not simple.'],
  broken: ['broken', 'You would know.'],
  perfect: ['perfect', 'You say that to all of them.'],
  revert: ['undo', 'The safe word.'],
  ultrathink: ['think harder', 'Louder thinking, by request.'],
  slop: ['slop', 'You can tell, apparently.'],
};

const ARCHETYPE = {
  NA: ['Night-Shift Spectator', 'Awake at 2am, watching someone else do it.'],
  NM: ['Midnight Backseat Driver', 'Awake at 2am, telling it exactly how.'],
  DA: ['Absentee Landlord', 'Collects the commits. Never visits the property.'],
  DM: ['Helicopter Reviewer', 'Hovers over every diff. Types no for a living.'],
};
const TASTE = {
  FX: 'One lab. Top shelf.',
  FE: 'One lab. House pour.',
  SX: 'Many labs. All of them expensive.',
  SE: 'Many labs. Whatever is cheapest tonight.',
};

export function persona(stats) {
  const topVendor = stats.vendors[0];
  const night = stats.nightShare >= 0.25;
  const absent = stats.toolsPerPrompt >= 12;
  const faithful = !topVendor || topVendor.share >= 0.85;
  const lavish = stats.flagshipShare >= 0.6;
  const code = `${night ? 'N' : 'D'}${absent ? 'A' : 'M'}${faithful ? 'F' : 'S'}${lavish ? 'X' : 'E'}`;
  const [name, line] = ARCHETYPE[code.slice(0, 2)];
  const perPrompt = Math.max(1, Math.round(stats.toolsPerPrompt));
  return {
    code,
    name,
    line,
    taste: TASTE[code.slice(2)],
    traits: [
      night
        ? { letter: 'N', word: 'Nocturnal', proof: `${pct(stats.nightShare)} of prompts sent between 10pm and 5am` }
        : { letter: 'D', word: 'Diurnal', proof: `${pct(1 - stats.nightShare)} of prompts sent at a reasonable hour` },
      absent
        ? { letter: 'A', word: 'Absentee', proof: `${plural(perPrompt, 'tool call')} per prompt, unsupervised` }
        : { letter: 'M', word: 'Micromanager', proof: `A new instruction every ${plural(perPrompt, 'tool call')}` },
      faithful
        ? { letter: 'F', word: 'Faithful', proof: topVendor ? `${pct(topVendor.share)} of tokens went to ${topVendor.name}` : 'Nobody else got a look in' }
        : { letter: 'S', word: 'Serial', proof: `${plural(stats.vendors.length, 'lab')}, none of them exclusive` },
      lavish
        ? { letter: 'X', word: 'Maximalist', proof: `${pct(stats.flagshipShare)} of tokens on flagship models` }
        : { letter: 'E', word: 'Economical', proof: `Only ${pct(stats.flagshipShare)} of tokens on flagship models` },
    ],
  };
}

export function buildStory(stats, { label = '', demo = false, repo = 'github.com/TheCromazone/cuckcode-wrapped' } = {}) {
  const pages = [];
  let chapter = 0;
  const page = (id, template, body) => pages.push({ id, template, chapter, theme: THEMES[chapter], ...body });
  const edition = label && label !== 'all' ? label : 'so far';
  const t = stats.tokens;
  const tell = (id) => stats.tells.find((entry) => entry.name === id)?.n || 0;

  // Chapter 1: the damage
  page('hello', 'teaser', {
    art: 'fan',
    big: 'You watched.',
    small: `CuckCode Wrapped ${edition}. Everything the models did in your name, and what you were doing instead.`,
  });

  const copies = t.total / WAR_AND_PEACE_TOKENS;
  page('tokens', 'count', {
    art: 'arcs',
    value: t.total,
    stages: LADDER.filter(([at]) => at <= t.total).map(([at, name]) => ({ at, label: name })),
    head: `**${words(t.total)} tokens** went through your machine.`,
    body:
      copies >= 2
        ? `That is about **${int(copies)} copies** of War and Peace. You read roughly none of it.`
        : `That is ${pct(copies)} of one War and Peace. Pace yourself.`,
  });

  if (stats.cacheShare >= 0.05) {
    page('cache', 'stat', {
      art: 'rings',
      head: `**${pct(stats.cacheShare)}** of that was a model re-reading its own notes.`,
      body: `Cache reads. ${words(t.cr)} tokens spent reminding a genius what it said thirty seconds ago.`,
      viz: {
        kind: 'split',
        parts: [
          { label: 'Re-read', share: stats.cacheShare },
          { label: 'New input', share: (t.in + t.cw) / t.total },
          { label: 'Written', share: t.out / t.total },
        ],
      },
    });
  }

  const priceLine =
    stats.cost >= 5000
      ? 'That is a used car. A decent one.'
      : stats.cost >= 1000
        ? 'On a flat plan, someone else ate the difference. If you pay by the token, sit down.'
        : stats.cost >= 100
          ? 'A good dinner every week, spent on being told you are absolutely right.'
          : 'Restraint, or a late start. We will know next year.';
  page('cost', 'stat', {
    art: 'blobs',
    head: `At list price, that is **${money(stats.cost)}**.`,
    body: priceLine,
    note: stats.unpriced.length ? `${list(stats.unpriced.slice(0, 3))} ${stats.unpriced.length === 1 ? 'is not on our price list, so it counts' : 'are not on our price list, so they count'} as free.` : '',
  });

  // Chapter 2: who did the work
  chapter = 1;
  page('cast', 'teaser', { art: 'rings', big: 'It was not you.', small: 'Meet the ones who actually did it.' });

  if (stats.models.length) {
    page('models', 'list', {
      art: 'fan',
      title: 'Your top models',
      rows: stats.models.slice(0, 5).map((model, index) => ({
        name: model.name,
        value: pct(model.share),
        hint: index === 0 ? TIER_QUIP[model.tier] : `${short(model.tokens)} tokens from ${model.vendor}`,
      })),
    });
  }

  const [lab, second] = stats.vendors;
  if (lab) {
    const split = { kind: 'split', parts: stats.vendors.slice(0, 4).map((vendor) => ({ label: vendor.name, share: vendor.share })) };
    if (!second) {
      page('loyalty', 'stat', {
        art: 'arcs',
        head: `You stayed faithful to **${lab.name}**.`,
        body: 'Not out of principle. You just never looked up from the terminal long enough to notice anyone else.',
      });
    } else if (lab.share >= 0.9) {
      page('loyalty', 'stat', {
        art: 'arcs',
        head: `**${lab.name}** got **${pct(lab.share)}** of you.`,
        body: `${second.name} got the rest, on the side. ${lab.name} does not need to know.`,
        viz: split,
      });
    } else {
      page('loyalty', 'stat', {
        art: 'arcs',
        head: `You spread yourself across **${stats.vendors.length} labs**.`,
        body: `${lab.name} had you ${pct(lab.share)} of the time, ${second.name} ${pct(second.share)}. Each was told it was the only one.`,
        viz: split,
      });
    }
  }

  if (stats.harnesses.length > 1) {
    page('harnesses', 'list', {
      art: 'blobs',
      title: 'Where you let them in',
      rows: stats.harnesses.slice(0, 5).map((harness) => ({
        name: harness.name,
        value: plural(harness.sessions, 'session'),
        hint: `${short(harness.tokens)} tokens over ${hoursOf(harness.activeMs)}`,
      })),
    });
  } else if (stats.harnesses.length === 1) {
    page('harnesses', 'stat', {
      art: 'blobs',
      head: `All of it happened in **${stats.harnesses[0].name}**.`,
      body: `One window, one chair, ${plural(stats.sessions, 'session')} of you watching.`,
    });
  }

  if (stats.effort) {
    const level = stats.effort.name;
    const line = /xhigh|max/.test(level)
      ? 'You ordered the deepest thinking on the menu every time, like someone who asks for the wine list and says the top one.'
      : /high/.test(level)
        ? 'You asked them to try hard. They always say they do.'
        : 'Budget thinking. Bold, given what you were asking for.';
    page('effort', 'stat', {
      art: 'rings',
      head: `**${pct(stats.effort.share)}** of replies ran at **${level}** effort.`,
      body: stats.thinkMs > 6e5 ? `${line} They spent ${hoursOf(stats.thinkMs)} just thinking.` : line,
    });
  }

  if (stats.local?.count && stats.local.husks === stats.local.count) {
    page('local', 'stat', {
      art: 'fan',
      head: `You keep **${plural(stats.local.count, 'open model')}** at home. Together they weigh **${bytes(stats.local.bytes)}**.`,
      body: `That is not weights, that is config files. You downloaded the idea of running your own, ${plural(stats.local.count, 'time')}, and then called someone bigger.`,
    });
  } else if (stats.local?.count) {
    const husks = stats.local.husks
      ? ` ${stats.local.husks === 1 ? 'One of them is' : `${int(stats.local.husks)} of them are`} under a megabyte. You downloaded the idea of a model.`
      : '';
    page('local', 'stat', {
      art: 'fan',
      head: `You keep **${plural(stats.local.count, 'open model')}** at home. **${bytes(stats.local.bytes)}** of weights.`,
      body:
        (stats.localTokens > 0
          ? `They produced ${words(stats.localTokens)} tokens. The rest of the time they sat there, loaded, while you called the big labs.`
          : 'They ran nothing we could find. Fully loaded, ready to go, and every night you called someone else.') + husks,
    });
  } else if (stats.local?.runtimes.length) {
    page('local', 'stat', {
      art: 'fan',
      head: `You installed **${list(stats.local.runtimes)}** and downloaded nothing.`,
      body: 'An empty stable. The intention was beautiful.',
    });
  }

  // Chapter 3: how you behaved
  chapter = 2;
  page('conduct', 'teaser', { art: 'blobs', big: 'Now, your behaviour.', small: 'Every prompt was logged. We only counted.' });

  if (stats.prompts > 0) {
    const peak = stats.peakHour;
    const sent = plural(stats.hours[peak], 'thing');
    const line =
      peak < 5
        ? `Nothing good is typed at ${clock(peak)}. You typed ${sent}.`
        : peak < 9
          ? 'Before breakfast. The models were not ready for you either.'
          : peak < 18
            ? 'Office hours. Somebody may be paying you to supervise this.'
            : peak < 22
              ? 'After dinner, when the real delegating gets done.'
              : `Late. One more prompt, you said, ${int(stats.hours[peak])} times.`;
    page('hours', 'stat', {
      art: 'arcs',
      head: `Your peak hour was **${clock(peak)}**.`,
      body: stats.nightShare >= 0.15 ? `${line} **${pct(stats.nightShare)}** of your prompts came between 10pm and 5am.` : line,
      viz: { kind: 'hours', hours: stats.hours, peak },
    });
  }

  const leaned = stats.tells.filter((entry) => TELL_COPY[entry.name]).slice(0, 5);
  if (leaned.length >= 3) {
    page('tells', 'list', {
      art: 'rings',
      title: 'Words you leaned on',
      rows: leaned.map((entry) => ({ name: `“${TELL_COPY[entry.name][0]}”`, value: `×${int(entry.n)}`, hint: TELL_COPY[entry.name][1] })),
    });
  }

  if (stats.typed > 0 && t.out > 0) {
    const ratio = t.out / Math.max(1, stats.words);
    page('ratio', 'stat', {
      art: 'fan',
      head: `You typed **${plural(stats.words, 'word')}**. They wrote back **${words(t.out)} tokens**.`,
      body:
        `About ${int(ratio)} of theirs for every one of yours. Your median prompt was ${plural(stats.medianWords, 'word')}.` +
        (stats.longestPrompt > 250 ? ` Your longest ran ${int(stats.longestPrompt)}, which is a letter.` : ''),
    });
  }

  const please = tell('please');
  const thanks = tell('thanks');
  const sorry = tell('sorry');
  const swears = tell('swears');
  if (please + thanks + sorry + swears > 0) {
    const extras =
      (sorry ? ` You apologised ${plural(sorry, 'time')}. They did not need it. You did.` : '') +
      (stats.shouting ? ` ${plural(stats.shouting, 'prompt was', 'prompts were')} entirely in capitals.` : '');
    if (please + thanks >= swears) {
      page('manners', 'stat', {
        art: 'blobs',
        head: `You said please **${plural(please, 'time')}** and thank you **${plural(thanks, 'time')}**.`,
        body: `To a text box.${swears ? ` You also swore at it ${plural(swears, 'time')}, so it evens out.` : ''}${extras}`,
      });
    } else {
      page('manners', 'stat', {
        art: 'blobs',
        head: `You swore at them **${plural(swears, 'time')}**.`,
        body: `You said please ${plural(please, 'time')}. They helped either way, which should bother you more than it does.${extras}`,
      });
    }
  }

  if (stats.startsNo >= 3) {
    const undo = tell('revert');
    page('no', 'stat', {
      art: 'arcs',
      head: `**${plural(stats.startsNo, 'prompt')}** began with the word no.`,
      body: `Followed, we assume, by what you wanted the first time and did not say.${undo ? ` You asked to undo things ${plural(undo, 'time')}.` : ''}`,
    });
  }

  if (stats.shell.n > 0) {
    const sins = [];
    if (stats.shell.rmrf) sins.push(`${int(stats.shell.rmrf)} used rm -rf`);
    if (stats.shell.force) sins.push(`${int(stats.shell.force)} force-pushed`);
    if (stats.shell.reset) sins.push(`${int(stats.shell.reset)} reset hard`);
    if (stats.shell.sudo) sins.push(`${int(stats.shell.sudo)} asked for sudo`);
    if (stats.shell.noverify) sins.push(`${int(stats.shell.noverify)} skipped the hooks`);
    page('shell', 'stat', {
      art: 'rings',
      head: `They ran **${plural(stats.shell.n, 'command')}** on your machine.`,
      body: sins.length ? `${list(sins)}. You were in the room for all of it.` : 'No rm -rf, no force pushes that we could find. They were gentle with you.',
    });
  }

  if (stats.perm.total >= 5) {
    const unattended = stats.perm.total - stats.perm.denied - stats.perm.byHand;
    page('consent', 'stat', {
      art: 'fan',
      head: `They asked permission **${plural(stats.perm.total, 'time')}**. The answer was yes **${pct(stats.perm.yes)}** of the time.`,
      body: `You clicked approve by hand ${plural(stats.perm.byHand, 'time')}. The other ${int(unattended)} were waved through by rules and classifiers you set up so you would not have to look. You looked anyway.`,
    });
  }

  if (stats.compactions > 0) {
    page('memory', 'stat', {
      art: 'blobs',
      head: `They forgot everything **${plural(stats.compactions, 'time')}**.`,
      body:
        (stats.dropped > 0 ? `${words(stats.dropped)} tokens of shared history, squeezed into a paragraph. ` : 'A whole conversation, squeezed into a paragraph. ') +
        'You carried on as if nothing had happened.',
    });
  }

  if (stats.interrupts > 0) {
    page('stop', 'stat', {
      art: 'arcs',
      head: `You pulled the plug **${plural(stats.interrupts, 'time')}**.`,
      body: 'Mid-sentence. They never bring it up afterwards, which is the kindest thing about them.',
    });
  }

  // Chapter 4: what there is to show for it
  chapter = 3;
  page('yield', 'teaser', { art: 'arcs', big: 'And for what.', small: 'Let us see what all that watching produced.' });

  if (stats.projects.length) {
    page('projects', 'list', {
      art: 'rings',
      title: 'Where it all went',
      rows: stats.projects.slice(0, 5).map((project) => ({
        name: project.name,
        value: pct(project.tokens / Math.max(1, t.total)),
        hint: `${plural(project.sessions, 'session')}, ${duration(project.activeMs)}, ${money(project.cost)}`,
      })),
    });
  }

  if (stats.oneShot >= 2) {
    page('graveyard', 'stat', {
      art: 'blobs',
      head: `**${plural(stats.oneShot, 'project')}** got exactly one session.`,
      body:
        'You opened a folder, described a dream, and never went back.' +
        (stats.scratchSessions ? ` ${plural(stats.scratchSessions, 'more session')} happened in no real folder at all.` : ''),
    });
  }

  const big = stats.days.biggest;
  if (big && big.tok > 0) {
    page('bigday', 'stat', {
      art: 'fan',
      head: `On **${dayName(big.day)}** you burned **${words(big.tok)} tokens** in one day.`,
      body:
        `${money(big.cost)} at list price${big.prompts ? `, across ${plural(big.prompts, 'prompt')}` : ''}. We hope it shipped.` +
        (stats.days.streak >= 3 ? ` Your longest streak was ${int(stats.days.streak)} days in a row.` : ''),
      viz: /^\d{4}$/.test(label) ? { kind: 'year', months: calendar(Number(label), stats.days.tokens, big.day), active: stats.days.active } : undefined,
    });
  }

  const sitting = stats.longest;
  if (sitting && sitting.activeMs >= 20 * 60_000) {
    const where = sitting.project ? `In ${sitting.harness}, on ${sitting.project}.` : `In ${sitting.harness}.`;
    const named = sitting.title ? ` It was called “${clip(sitting.title, 60)}”.` : '';
    const opened = sitting.firstPrompt ? ` It began: “${clip(sitting.firstPrompt, 90)}”` : '';
    page('sitting', 'stat', {
      art: 'arcs',
      head: `Your longest sitting was **${duration(sitting.activeMs)}**.`,
      body: `${where}${named}${opened}`,
      private: true, // quotes the person's own words: never drawn on the share poster
    });
  }

  if (stats.lines.added > 0) {
    const per = stats.words > 0 ? stats.lines.added / stats.words : 0;
    page('lines', 'stat', {
      art: 'rings',
      head: `They wrote **${plural(stats.lines.added, 'line')}** into your files.`,
      body:
        per >= 1
          ? `You typed ${plural(stats.words, 'word')} asking for them. ${per.toFixed(1)} lines of code per word of instruction, which is either leverage or abdication.`
          : `You typed ${plural(stats.words, 'word')} asking for them. More talk than code. A real manager.`,
    });
  }

  const git = stats.git;
  if (git && git.commits > 0) {
    const extras =
      (git.repeated ? ` Your most-used commit message was “${clip(git.repeated.name, 40)}”, ${plural(git.repeated.n, 'time')}.` : '') +
      (git.late ? ` ${plural(git.late, 'commit')} landed between midnight and 5am.` : '');
    if (git.ai > 0) {
      page('git', 'stat', {
        art: 'blobs',
        head: `**${pct(git.aiShare)}** of your commits are co-signed by a model.`,
        body: `${int(git.ai)} of ${int(git.commits)}, across ${plural(git.repos, 'repo')}. The rest are yours, allegedly.${extras}`,
      });
    } else {
      page('git', 'stat', {
        art: 'blobs',
        head: `**${plural(git.commits, 'commit')}**, and not one admits a model was involved.`,
        body: `No co-author lines. Discreet. We respect it and do not believe it.${extras}`,
      });
    }
  }

  const hub = stats.github;
  if (hub) {
    const when = /^\d{4}$/.test(label) ? `in ${label}` : 'in the last year';
    const unloved = hub.createdUnstarred === hub.created ? (hub.created === 1 ? 'It has no stars' : 'None has a star') : `${int(hub.createdUnstarred)} have no stars`;
    page('github', 'stat', {
      art: 'fan',
      head: `GitHub counted **${plural(hub.contributions, 'contribution')}** from ${hub.login}.`,
      body: hub.created
        ? `You started ${plural(hub.created, 'repo')} ${when}. ${unloved}. The models wrote the code; the ideas were all you.`
        : `No new repos ${when}. For once, the restraint was yours.`,
    });
  }

  // Chapter 5: the verdict
  chapter = 4;
  const who = persona(stats);
  page('verdict', 'teaser', { art: 'rings', big: 'So what are you.', small: 'Four letters. No appeal.' });
  const figures = [
    { label: 'Tokens', value: short(t.total) },
    { label: 'List price', value: money(stats.cost) },
    { label: 'Hours watched', value: int(stats.activeMs / 36e5) },
    { label: 'Sessions', value: int(stats.sessions) },
  ];
  page('card', 'card', { art: 'fan', ...who, edition, figures });
  page('recap', 'recap', {
    art: 'arcs',
    edition,
    models: stats.models.slice(0, 5).map((model) => model.name),
    projects: stats.projects.slice(0, 5).map((project) => project.name),
    figures: figures.slice(0, 3),
    code: who.code,
    name: who.name,
    sign: 'See you next year. Bring a budget.',
    repo,
  });

  return { edition, demo, pages };
}
