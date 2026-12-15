// MotoGP Wiki scraper: pulls season + race data from English Wikipedia
// via the MediaWiki parse API and writes JSON files the site reads.
//
// Usage:  node scraper/scrape.mjs [fromYear] [toYear] [--class=<key>]   (default 1949 2026, every class; keys: premier 350cc intermediate lightweight 50cc-80cc sidecar motoe)
//         add --refresh to ignore the local page cache

import * as cheerio from 'cheerio';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE_DIR = path.join(ROOT, 'cache');
const OUT_DIR = path.join(ROOT, 'site', 'data');
const API = 'https://en.wikipedia.org/w/api.php';
const UA = 'MotoGPWikiBuilder/1.0 (personal educational project; Node.js fetch)';

const args = process.argv.slice(2);
const REFRESH = args.includes('--refresh');
const nums = args.filter(a => /^\d{4}$/.test(a)).map(Number);
const FROM = nums[0] ?? 1949;
const TO = nums[1] ?? nums[0] ?? 2026;

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------------------------------------------------------------- fetching
async function fetchPage(title) {
  const safe = title.replace(/[^\w\-]+/g, '_');
  const file = path.join(CACHE_DIR, safe + '.json');
  if (!REFRESH) {
    try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch {}
  }
  const url = `${API}?action=parse&format=json&formatversion=2&redirects=1&prop=text|revid&maxlag=5&page=${encodeURIComponent(title)}`;
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Encoding': 'gzip' } });
      if (res.status === 429 || res.status >= 500) {
        const wait = (parseInt(res.headers.get('retry-after')) || 5 * attempt) * 1000;
        if (attempt < 6) { await sleep(wait); continue; }
        throw new Error('HTTP ' + res.status);
      }
      const json = await res.json();
      if (json.error?.code === 'maxlag') throw new Error('maxlag');
      const out = json.error ? { missing: true, title } : { title: json.parse.title, revid: json.parse.revid, html: json.parse.text };
      await fs.writeFile(file, JSON.stringify(out));
      await sleep(700); // be polite to Wikipedia (avoids HTTP 429)
      return out;
    } catch (e) {
      if (attempt === 6) throw e;
      await sleep(1000 * attempt * attempt);
    }
  }
}

// ---------------------------------------------------------------- helpers
const clean = s => s.replace(/\[\s*(\d+|[a-z]|note \d+|citation needed)\s*\]/gi, '').replace(/\s+/g, ' ').trim();

function stripNoise($, el) {
  $(el).find('sup.reference, style, link, .mw-ref, .sortkey, .reference, [style*="display:none"], .mw-editsection').remove();
}

function cellInfo($, cell) {
  const c = $(cell).clone();
  stripNoise($, c);
  const sup = clean(c.find('sup').map((i, s) => $(s).text()).get().join(' '));
  const link = c.find('a[href^="/wiki/"]').not('.image, .mw-file-description').first().attr('href');
  const flagEl = c.find('span.flagicon img, img').first();
  const flag = flagEl.attr('alt') || null;
  const withSup = clean(c.text());
  c.find('sup').remove();
  return {
    text: clean(c.text()),
    full: withSup,
    sup,
    link: link ? decodeURIComponent(link.replace('/wiki/', '').split('#')[0]).replace(/_/g, ' ') : null,
    flag: flag && flag.length < 40 ? flag : null,
    th: cell.tagName === 'th',
  };
}

// Expand a table into a rectangular grid, honouring rowspan / colspan.
function tableGrid($, table) {
  const rows = $(table).children('tbody, thead, tfoot').children('tr').add($(table).children('tr'));
  const grid = [];
  rows.each((r, tr) => {
    grid[r] = grid[r] || [];
    let col = 0;
    $(tr).children('th, td').each((_, cell) => {
      while (grid[r][col]) col++;
      const info = cellInfo($, cell);
      const rs = Math.min(parseInt($(cell).attr('rowspan')) || 1, 200);
      const cs = Math.min(parseInt($(cell).attr('colspan')) || 1, 60);
      for (let i = 0; i < rs; i++) {
        grid[r + i] = grid[r + i] || [];
        for (let j = 0; j < cs; j++) grid[r + i][col + j] = { ...info, spanned: i > 0 || j > 0, rowSpanned: i > 0 };
      }
      col += cs;
    });
  });
  // header = leading rows that contain no <td>
  let h = 0;
  while (h < grid.length && grid[h].every(c => c?.th)) h++;
  if (h === 0) h = 1;
  const width = Math.max(...grid.map(r => r.length));
  const headers = [];
  for (let c = 0; c < width; c++) {
    const parts = [];
    for (let r = 0; r < h; r++) { const t = grid[r][c]?.text; if (t && !parts.includes(t)) parts.push(t); }
    headers.push(parts.join(' '));
  }
  return { headers, rows: grid.slice(h).filter(Boolean) };
}

const findCol = (headers, ...res) => {
  for (const re of res) { const i = headers.findIndex(h => re.test(h)); if (i >= 0) return i; }
  return -1;
};
const val = (row, i) => (i >= 0 && row[i] ? row[i].text : null);
// first number only: "30 (31)" → 30 (pre-1990s totals list counted points, then all points in brackets)
const num = s => { const m = String(s ?? '').replace(/,/g, '').match(/\d+(\.\d+)?/); return m ? parseFloat(m[0]) : null; };

// Walk headings + tables in document order so each table knows its section.
function sectionedTables($) {
  const out = [];
  const ctx = { h2: '', h3: '', h4: '' };
  $('h2, h3, h4, table.wikitable').each((_, el) => {
    if (el.tagName === 'table') {
      if ($(el).parents('table.wikitable').length) return; // skip tables nested in other data tables
      out.push({ el, ctx: { ...ctx }, context: [ctx.h2, ctx.h3, ctx.h4].filter(Boolean).join(' › ') });
    } else {
      const t = clean($(el).text());
      if (el.tagName === 'h2') { ctx.h2 = t; ctx.h3 = ''; ctx.h4 = ''; }
      if (el.tagName === 'h3') { ctx.h3 = t; ctx.h4 = ''; }
      if (el.tagName === 'h4') ctx.h4 = t;
    }
  });
  return out;
}

function paragraphs($, { maxLead = 4, sectionRe = null, maxSection = 8 } = {}) {
  const root = $('.mw-parser-output').first();
  const lead = [], section = [];
  let inLead = true, inSection = false;
  root.children().each((_, el) => {
    const $el = $(el);
    const heading = $el.is('h2') ? $el : $el.is('.mw-heading2') ? $el.find('h2') : null;
    if (heading) {
      inLead = false;
      inSection = !!(sectionRe && sectionRe.test(clean(heading.text())));
      return;
    }
    if ($el.is('p')) {
      const c = $el.clone(); stripNoise($, c);
      const t = clean(c.text());
      if (t.length < 40) return;
      if (inLead && lead.length < maxLead) lead.push(t);
      else if (inSection && section.length < maxSection) section.push(t);
    }
  });
  return { lead, section };
}

// ---------------------------------------------------------------- season
const isPremierCtx = ctx => !/moto2|moto3|motoe|\b250|\b125|\b350|\b80\s?cc|\b50\s?cc|sidecar|rookies|junior|lightweight|formula/i.test(ctx);

// Every World Championship class that raced at the Grands Prix, in display order.
//  labels:   the class name from a given year onwards
//  dedicated(y): titles of an article about that class alone, tried first
//  winner:   header of this class's winner column in the combined results table
//  ctxOk(ctx, dedicated): does a table in this section belong to the class?
//    (on a combined season article each class has its own labelled section;
//     on a dedicated article everything belongs to it)
//  raceCtxOk / raceRe: how the class is labelled on race articles (sections / infobox)
const notOther = re => (ctx, dedicated) => dedicated && !re.test(ctx);
const CLASSES = [
  {
    key: 'premier', short: 'Premier', names: '500cc → MotoGP', labels: [[1949, '500cc'], [2002, 'MotoGP']], from: 1949, to: 9999,
    dedicated: y => [y + ' MotoGP World Championship'],
    winner: [/motogp winner/i, /^500\s?cc winner/i, /winning rider/i, /^winner/i],
    ctxOk: ctx => isPremierCtx(ctx), raceCtxOk: ctx => isPremierCtx(ctx), raceRe: /^(motogp|500)/i,
  },
  {
    key: '350cc', short: '350cc', names: '350cc', labels: [[1949, '350cc']], from: 1949, to: 1982,
    dedicated: () => [], winner: [/^350\s?cc winner/i],
    ctxOk: ctx => /\b350/i.test(ctx), raceCtxOk: ctx => /\b350/i.test(ctx), raceRe: /^350/i,
  },
  {
    key: 'intermediate', short: 'Intermediate', names: '250cc → Moto2', labels: [[1949, '250cc'], [2010, 'Moto2']], from: 1949, to: 9999,
    dedicated: y => (y >= 2012 ? [y + ' Moto2 World Championship'] : []),
    winner: [/moto2 winner/i, /^250\s?cc winner/i, /winning rider/i],
    ctxOk: (ctx, dedicated) => (dedicated ? !/motogp|moto3|motoe|rookies/i.test(ctx) : /moto2|\b250/i.test(ctx)),
    raceCtxOk: ctx => /moto2|\b250/i.test(ctx), raceRe: /^(moto2|250)/i,
  },
  {
    key: 'lightweight', short: 'Lightweight', names: '125cc → Moto3', labels: [[1949, '125cc'], [2012, 'Moto3']], from: 1949, to: 9999,
    dedicated: y => (y >= 2012 ? [y + ' Moto3 World Championship'] : []),
    winner: [/moto3 winner/i, /^125\s?cc winner/i, /winning rider/i],
    ctxOk: (ctx, dedicated) => (dedicated ? !/motogp|moto2|motoe|rookies/i.test(ctx) : /moto3|\b125/i.test(ctx)),
    raceCtxOk: ctx => /moto3|\b125/i.test(ctx), raceRe: /^(moto3|125)/i,
  },
  {
    key: '50cc-80cc', short: '50cc / 80cc', names: '50cc → 80cc', labels: [[1962, '50cc'], [1984, '80cc']], from: 1962, to: 1989,
    dedicated: () => [], winner: [/^(50|80)\s?cc winner/i],
    ctxOk: ctx => /\b(50|80)\s?cc/i.test(ctx), raceCtxOk: ctx => /\b(50|80)\s?cc/i.test(ctx), raceRe: /^(50|80)\s?cc/i,
  },
  {
    key: 'sidecar', short: 'Sidecar', names: 'Sidecars', labels: [[1949, 'Sidecar']], from: 1949, to: 1996,
    dedicated: () => [], winner: [/sidecar/i],
    ctxOk: ctx => /sidecar/i.test(ctx), raceCtxOk: ctx => /sidecar/i.test(ctx), raceRe: /^sidecar/i,
    championsList: 'Sidecar World Championship', // champions for every season, incl. those the season articles skip
  },
  {
    key: 'motoe', short: 'MotoE', names: 'MotoE (electric)', labels: [[2019, 'MotoE']], from: 2019, to: 9999,
    dedicated: y => [y + ' MotoE World Championship', y + ' MotoE World Cup'], noCombined: true, twoRaces: true,
    winner: [/winning rider/i, /^winner/i],
    ctxOk: (ctx, dedicated) => dedicated && !/motogp|moto2|moto3/i.test(ctx), raceCtxOk: ctx => /motoe/i.test(ctx), raceRe: /^motoe/i,
  },
];
for (const c of CLASSES) c.label = y => c.labels.filter(([from]) => y >= from).at(-1)?.[1] || c.labels[0][1];

function parseSeason($, year, cls, dedicated) {
  const ctxOk = t => cls.ctxOk(t.context, dedicated);
  const tables = sectionedTables($).map(t => ({ ...t, ...tableGrid($, t.el) }));

  // Calendar
  const cal = tables.find(t => findCol(t.headers, /^round/i) >= 0 && findCol(t.headers, /circuit/i) >= 0 && findCol(t.headers, /date/i) >= 0);
  const calendar = [];
  if (cal) {
    const ci = { round: findCol(cal.headers, /^round/i), date: findCol(cal.headers, /date/i), gp: findCol(cal.headers, /grand prix|race/i), circuit: findCol(cal.headers, /circuit/i) };
    for (const r of cal.rows) {
      const round = num(val(r, ci.round));
      if (!round || r[ci.round]?.rowSpanned) continue;
      calendar.push({ round, date: val(r, ci.date), officialName: val(r, ci.gp), circuit: val(r, ci.circuit), country: r[ci.gp]?.flag || r[ci.circuit]?.flag || null });
    }
  }

  // Results ("Grands Prix") table
  const res = tables.find(t => findCol(t.headers, /^round/i) >= 0 && findCol(t.headers, /report/i) >= 0);
  const races = [];
  if (res) {
    const h = res.headers;
    const ci = {
      round: findCol(h, /^round/i), gp: findCol(h, /grand prix|^race$/i), date: findCol(h, /date/i), location: findCol(h, /location|circuit/i),
      pole: findCol(h, /pole/i), fastest: findCol(h, /fastest/i),
      winner: findCol(h, ...cls.winner),
      team: findCol(h, /winning team/i), constructor: findCol(h, /winning constructor|winning manufacturer/i), report: findCol(h, /report/i),
    };
    for (const r of res.rows) {
      const round = num(val(r, ci.round));
      // A second row for the same round is a second race that weekend (MotoE)
      const same = round && races.find(x => x.round === round);
      if (same && cls.twoRaces && !same.winner2) same.winner2 = val(r, ci.winner);
      if (!round || same) continue;
      const calRow = calendar.find(c => c.round === round) || {};
      races.push({
        round,
        name: val(r, ci.gp),
        date: calRow.date || val(r, ci.date),
        officialName: calRow.officialName || null,
        circuit: calRow.circuit || val(r, ci.location),
        country: calRow.country || r[ci.gp]?.flag || null,
        pole: val(r, ci.pole), fastestLap: val(r, ci.fastest),
        winner: val(r, ci.winner), winnerFlag: r[ci.winner]?.flag || null,
        team: val(r, ci.team), constructor: val(r, ci.constructor),
        page: r[ci.report]?.link || null,
      });
    }
  }
  // Rounds on the calendar that never reached the results table (e.g. cancelled)
  for (const c of calendar) if (!races.some(r => r.round === c.round)) races.push({ ...c, name: c.officialName, cancelled: true });
  // "Race cancelled" spans the pole/fastest/winner cells when a race was called off on the day.
  for (const r of races) {
    // e.g. "No 125cc and Moto2 race" in the winner cell: the class did not race at this meeting
    if (/^no\b.*\brace|not held|^n\/a$|^[—–-]$/i.test(r.winner || '')) { r.winner = null; continue; }
    if ([r.winner, r.pole, r.fastestLap].some(v => /cancel|abandon/i.test(v || ''))) {
      r.raceCancelled = true;
      for (const k of ['winner', 'pole', 'fastestLap', 'team', 'constructor']) if (/cancel|abandon/i.test(r[k] || '')) r[k] = null;
    }
  }
  const hasWinnerCol = races.some(r => r.winner);
  // Old meetings did not always run every class: no race for this class that day.
  for (const r of races) if (hasWinnerCol && !r.cancelled && !r.raceCancelled && !r.winner) r.noRace = true;
  races.sort((a, b) => a.round - b.round);

  // Riders' standings: first premier-class Pos/Rider/Pts table
  const st = tables.find(t => ctxOk(t) && findCol(t.headers, /^(pos|place)/i) === 0 && findCol(t.headers, /^(rider|biker)/i) >= 0 && findCol(t.headers, /^(pts|points)$/i) >= 0 && t.rows.length > 5);
  const standings = [];
  let roundCodes = [];
  if (st) {
    const h = st.headers;
    const ci = { pos: 0, rider: findCol(h, /^(rider|biker)/i), bike: findCol(h, /^(bike(?!r)|machine|motorcycle|manufacturer|constructor)/i), team: findCol(h, /^team/i), country: findCol(h, /^(country|nation)/i), pts: findCol(h, /^(pts|points)$/i) };
    const firstRound = Math.max(ci.rider, ci.bike, ci.team, ci.country) + 1;
    // round columns sit between the rider details and the points; skip stray info columns
    const roundCols = [];
    for (let c = firstRound; c < ci.pts; c++) if (!/^(no\.?|number|country|wins)$/i.test(h[c])) roundCols.push(c);
    roundCodes = roundCols.map(c => h[c] || '');
    for (const r of st.rows) {
      const rider = val(r, ci.rider);
      if (!rider || /^(rider|biker)$/i.test(rider) || r[ci.rider]?.rowSpanned) continue;
      const pts = val(r, ci.pts);
      if (pts == null || /pts|points/i.test(pts)) continue;
      standings.push({
        pos: val(r, ci.pos), rider, flag: r[ci.rider]?.flag || val(r, ci.country) || null, bike: val(r, ci.bike), team: val(r, ci.team),
        points: num(pts),
        results: roundCols.map(c => { const x = r[c]; return x ? (x.sup ? `${x.text}|${x.sup}` : x.text) : ''; }),
      });
    }
  }

  // Constructors' standings
  const cs = tables.find(t => ctxOk(t) && t.el !== st?.el && findCol(t.headers, /^(pos|place)/i) === 0 && findCol(t.headers, /^(constructor|manufacturer)/i) >= 0 && findCol(t.headers, /^(pts|points)$/i) >= 0);
  const constructors = [];
  if (cs) {
    const ci = { pos: 0, name: findCol(cs.headers, /^(constructor|manufacturer)/i), pts: findCol(cs.headers, /^(pts|points)$/i) };
    for (const r of cs.rows) {
      const name = val(r, ci.name);
      if (!name || /constructor|manufacturer/i.test(name) || r[ci.name]?.rowSpanned) continue;
      constructors.push({ pos: val(r, ci.pos), name, points: num(val(r, ci.pts)) });
    }
  }

  // Entry list (teams & riders)
  const en = tables.find(t => ctxOk(t) && findCol(t.headers, /^team/i) >= 0 && findCol(t.headers, /^(rider|biker)/i) >= 0 && findCol(t.headers, /^rounds?/i) >= 0);
  const entries = [];
  if (en) {
    const h = en.headers;
    const ci = { team: findCol(h, /^team/i), cons: findCol(h, /^(constructor|manufacturer)/i), bike: findCol(h, /^motorcycle/i), tyres: findCol(h, /^tyre/i), no: findCol(h, /^no\.?$/i), rider: findCol(h, /^(rider|biker)/i), rounds: findCol(h, /^rounds?/i) };
    for (const r of en.rows) {
      const rider = val(r, ci.rider);
      if (!rider || /^(rider|biker)$/i.test(rider)) continue;
      entries.push({ team: val(r, ci.team), constructor: val(r, ci.cons), motorcycle: val(r, ci.bike), tyres: val(r, ci.tyres), number: val(r, ci.no), rider, flag: r[ci.rider]?.flag || null, rounds: val(r, ci.rounds) });
    }
  }

  const { lead, section } = paragraphs($, { sectionRe: /season summary|summary/i });
  return { year, classKey: cls.key, className: cls.label(year), races, roundCodes, standings, constructors, entries, intro: lead, summary: section };
}

// ---------------------------------------------------------------- race
function parseRace($, cls) {
  // Infobox: general details before the first class sub-header
  const info = {};
  $('table.infobox').first().find('tr').each((_, tr) => {
    const th = $(tr).children('th'), td = $(tr).children('td');
    if (th.length === 1 && td.length === 0 && Object.keys(info).length > 1) return false;
    if (th.length === 1 && td.length === 1) {
      const c = td.clone(); stripNoise($, c);
      c.find('br').replaceWith(' · '); c.find('li').append(' · ');
      const k = clean(th.text()), v = clean(c.text()).replace(/^· |· $/g, '');
      if (k && v && k.length < 30) info[k] = v;
    }
  });

  let race = null, sprint = null, race2 = null;
  for (const t of sectionedTables($)) {
    const g = tableGrid($, t.el);
    if (findCol(g.headers, /^(rider|biker)/i) < 0 || (findCol(g.headers, /^laps/i) < 0 && findCol(g.headers, /time\/retired|^time$/i) < 0)) continue;
    const ctx = t.context;
    if (/qualif|practice|warm/i.test(ctx) || !cls.raceCtxOk(ctx)) continue;
    const isSprint = /sprint/i.test(ctx);
    const isRace2 = cls.twoRaces && /race 2/i.test(ctx);
    if (isSprint ? sprint : isRace2 ? race2 : race) continue;
    const h = g.headers;
    const ci = { pos: findCol(h, /^(pos|place)/i), no: findCol(h, /^no/i), rider: findCol(h, /^(rider|biker)/i), team: findCol(h, /^team/i), cons: findCol(h, /^(constructor|manufacturer|machine|bike(?!r))/i), laps: findCol(h, /^laps/i), time: findCol(h, /time|retired/i), grid: findCol(h, /^grid/i), pts: findCol(h, /^(pts|points)/i) };
    const rows = [];
    for (const r of g.rows) {
      const rider = val(r, ci.rider);
      if (!rider || /^(rider|biker)$/i.test(rider) || r[ci.rider]?.spanned) continue;
      if (r.filter(c => c && !c.spanned).length < 3) continue;
      rows.push({ pos: val(r, ci.pos), number: val(r, ci.no), rider, flag: r[ci.rider]?.flag || null, team: val(r, ci.team), constructor: val(r, ci.cons), laps: val(r, ci.laps), time: val(r, ci.time), grid: val(r, ci.grid), points: val(r, ci.pts) });
    }
    if (rows.length) { if (isSprint) sprint = rows; else if (isRace2) race2 = rows; else race = rows; }
  }
  // Per-class pole / fastest lap from the infobox sub-boxes ("MotoGP", "250cc", ...)
  let cur = null, sub = null, pole = null, fastestLap = null;
  $('table.infobox').first().find('tr').each((_, tr) => {
    const th = $(tr).children('th'), td = $(tr).children('td');
    const t = clean(th.first().text());
    if (th.length === 1 && td.length === 0) {
      if (/^pole/i.test(t)) sub = 'pole';
      else if (/^fastest/i.test(t)) sub = 'fastest';
      else if (/^podium/i.test(t)) sub = null;
      else if (/^(motogp|moto2|moto3|motoe|\d{2,3}\s?cc|sidecar)/i.test(t)) { cur = t; sub = null; }
    } else if (th.length === 1 && td.length === 1 && /^rider/i.test(t) && cur && cls.raceRe.test(cur)) {
      const v = clean(td.text());
      if (sub === 'pole' && !pole) pole = v;
      if (sub === 'fastest' && !fastestLap) fastestLap = v;
    }
  });
  const { lead } = paragraphs($, { maxLead: 3 });
  return { info, intro: lead, results: race, sprint: cls.key === 'premier' ? sprint : null, results2: cls.twoRaces ? race2 : null, infoboxPole: pole, infoboxFastest: fastestLap };
}

// ---------------------------------------------------------------- main
async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } }));
}

const ONLY = args.find(a => a.startsWith('--class='))?.split('=')[1];
const wikiUrl = t => 'https://en.wikipedia.org/wiki/' + encodeURIComponent(t.replace(/ /g, '_'));

// Champions list article (season | driver | passenger | bike | constructor) → { year: champion }
const championLists = {};
async function championsFromList(title) {
  if (championLists[title]) return championLists[title];
  const page = await fetchPage(title);
  const out = {};
  if (!page.missing) {
    const $ = cheerio.load(page.html);
    $('table.wikitable').first().find('tr').each((_, tr) => {
      const cells = $(tr).children('th, td');
      const year = num($(cells[0]).text());
      if (cells.length < 4 || !year || year < 1900) return;
      const txt = i => { const c = $(cells[i]).clone(); stripNoise($, c); c.find('br').replaceWith(', '); return clean(c.text()).replace(/\s*,\s*$/, ''); };
      out[year] = { rider: txt(1) + ' / ' + txt(2), bike: txt(3), constructor: cells[4] ? txt(4) : null };
    });
  }
  return (championLists[title] = { out, source: { title: page.title, url: wikiUrl(page.title || title) } });
}

// Constructors' champions of every class, by year: tables "Year | 500cc | 350cc | ... | Sidecar".
let constructorsList = null;
const CONSTRUCTORS_TITLE = "List of Grand Prix motorcycle racing World Constructors' Champions";
async function constructorChampion(year, cls) {
  if (!constructorsList) {
    constructorsList = {};
    const page = await fetchPage(CONSTRUCTORS_TITLE);
    if (!page.missing) {
      const $ = cheerio.load(page.html);
      $('table.wikitable').each((_, t) => {
        const g = tableGrid($, t);
        if (!/^year/i.test(g.headers[0] || '')) return;
        for (const r of g.rows) {
          const y = num(r[0]?.text);
          if (!y || y < 1949) continue;
          g.headers.forEach((h, i) => {
            const v = (r[i]?.text || '').replace(/\*|\(\d+\)/g, '').trim();
            if (i > 0 && v) (constructorsList[y] ??= []).push([h, v]);
          });
        }
      });
    }
  }
  // the first matching column (for sidecars from 1979 that is the B2A championship)
  return (constructorsList[year] || []).find(([h]) => cls.raceRe.test(h))?.[1] || null;
}

// The season article's lead lists each class's champion as "50cc – Ángel Nieto (Bultaco)".
function championFromSeasonPage(html, cls) {
  const $ = cheerio.load(html);
  const box = $('.mw-parser-output').first().clone();
  box.find('.reference, style').remove();
  box.find('br, li, p, tr').before('\n');
  const lines = box.text().slice(0, 6000).split('\n').map(clean).filter(Boolean);
  for (const line of lines) {
    const m = line.match(/^(.+?)\s+[–-]\s+(.+?)\s*\(([^)]+)\)$/);
    if (m && cls.raceRe.test(m[1]) && m[2].length < 80) return { rider: m[2], bike: m[3] };
  }
  return null;
}

async function scrapeClass(year, cls) {
  const dedicatedTitles = cls.dedicated(year);
  const titles = [...dedicatedTitles, ...(cls.noCombined ? [] : [year + ' Grand Prix motorcycle racing season'])];
  let page = { missing: true }, dedicated = false;
  for (const [i, t] of titles.entries()) {
    page = await fetchPage(t);
    if (!page.missing) { dedicated = i < dedicatedTitles.length; break; }
  }
  if (page.missing) { if (!cls.noCombined) console.warn(year + ' ' + cls.label(year) + ': no season page found'); return null; }

  const season = parseSeason(cheerio.load(page.html), year, cls, dedicated);
  season.source = { title: page.title, url: wikiUrl(page.title), revid: page.revid };
  const hasWinners = season.races.some(r => r.winner);

  let ok = 0;
  for (const r of season.races.filter(r => r.page && !r.noRace)) {
    try {
      const rp = await fetchPage(r.page);
      if (rp.missing) continue;
      const { infoboxPole, infoboxFastest, ...rest } = parseRace(cheerio.load(rp.html), cls);
      Object.assign(r, rest);
      r.pole ||= infoboxPole; r.fastestLap ||= infoboxFastest;
      if (!r.winner && r.results?.[0]?.pos === '1') r.winner = r.results[0].rider;
      r.source = { title: rp.title, url: wikiUrl(rp.title), revid: rp.revid };
      if (r.results) ok++;
    } catch (e) { console.warn('  ' + year + ' ' + cls.key + ' R' + r.round + ': ' + e.message); }
  }
  // No winner column for this class: the article does not say which meetings it raced at,
  // so keep only the rounds whose race article has a classification for it.
  if (!hasWinners) season.races = season.races.filter(r => r.results);

  if (cls.championsList) {
    const list = await championsFromList(cls.championsList);
    if (list.out[year]) { season.champion = list.out[year]; season.championSource = list.source; }
  }
  // No standings table: take the champion from the season article's own list of champions
  if (!season.standings.length && !season.champion) {
    const c = championFromSeasonPage(page.html, cls);
    if (c) { season.champion = c; season.championSource = season.source; }
  }
  // No constructors' table: use the list of constructors' champions
  if (!season.constructors.length) {
    const name = await constructorChampion(year, cls);
    if (name) season.constructorChampion = name;
  }
  const champ = season.standings[0] || season.champion;
  // A class with no champion, no standings and no races that year did not take place
  if (!champ && !season.races.length) return null;

  await fs.mkdir(path.join(OUT_DIR, cls.key), { recursive: true });
  await fs.writeFile(path.join(OUT_DIR, cls.key, year + '.json'), JSON.stringify(season));
  const held = season.races.filter(r => !r.cancelled && !r.noRace).length;
  console.log(year + ' ' + cls.label(year).padEnd(7) + ': ' + held + ' races, ' + ok + ' classifications, ' + season.standings.length + ' riders, champion ' + (champ?.rider ?? '?'));
  return {
    name: season.className, title: page.title, rounds: held, raceData: hasWinners || ok > 0,
    champion: champ ? { rider: champ.rider, flag: champ.flag || null, bike: champ.bike || null, team: champ.team || null, points: champ.points ?? null } : null,
    constructorChampion: season.constructors[0]?.name || season.constructorChampion || null,
  };
}

// ---------------------------------------------------------------- summaries for the site
// riders.json: career numbers per rider per class; search.json: every season and race.
const isRiderName = n => !!n && /\s/.test(n.trim()) && !/^(unknown|n\/a)$/i.test(n.trim());
const nameKeyPlain = n => n.normalize('NFD').replace(/\p{M}/gu, '');
const nameKey = n => nameKeyPlain(n).toLowerCase().replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim();
const splitNames = n =>String(n || '').split(/\s*\/\s*|,\s+/).map(x => x.trim()).filter(isRiderName);

async function buildSummaries(index) {
  const riders = {};
  const search = [];
  const get = (name, flag, cls) => {
    // Spellings differ between articles ("Angel Nieto" / "Ángel Nieto"): merge on the name without accents
    const r = riders[nameKey(name)] ??= { n: name, f: null, c: {}, v: {} };
    r.v[name] = (r.v[name] || 0) + 1;
    if (flag && !r.f) r.f = flag;
    return r.c[cls] ??= { t: [], w: 0, p: 0, pl: 0, s: 0, y: [] };
  };
  const addYear = (x, y) => { if (!x.y.includes(y)) x.y.push(y); };
  for (const cls of CLASSES) {
    for (const entry of index) {
      if (!entry.classes[cls.key]) continue;
      const year = entry.year;
      const season = JSON.parse(await fs.readFile(path.join(OUT_DIR, cls.key, year + '.json'), 'utf8'));
      search.push([year + ' ' + season.className + ' season', '#/season/' + year + '/' + cls.key, entry.classes[cls.key].champion?.rider || '']);
      for (const st of season.standings) for (const n of splitNames(st.rider)) addYear(get(n, st.flag, cls.key), year);
      const champ = season.standings[0] || season.champion;
      if (champ) for (const n of splitNames(champ.rider)) { const x = get(n, champ.flag, cls.key); x.t.push(year); addYear(x, year); }
      for (const race of season.races) {
        if (race.cancelled || race.noRace) continue;
        search.push([year + ' ' + (race.name || '').replace(/ motorcycle Grand Prix$/i, ' GP').replace(/ Grand Prix$/i, ' GP') + ' (' + season.className + ')', '#/race/' + year + '/' + cls.key + '/' + race.round, race.winner || '', race.circuit || '']);
        for (const n of splitNames(race.pole)) get(n, null, cls.key).pl++;
        for (const res of [race.results, race.results2]) for (const row of res || []) for (const n of splitNames(row.rider)) {
          const x = get(n, row.flag, cls.key); x.s++; addYear(x, year);
          if (['1', '2', '3'].includes(row.pos)) x.p++;
        }
        for (const n of splitNames(race.winner)) get(n, null, cls.key).w++;
        const winner2 = race.winner2 || (race.results2?.[0]?.pos === '1' ? race.results2[0].rider : null);
        for (const n of splitNames(winner2)) get(n, null, cls.key).w++;
      }
    }
  }
  for (const r of Object.values(riders)) {
    for (const x of Object.values(r.c)) {
      x.y.sort((a, b) => a - b); x.t.sort((a, b) => a - b);
      x.t = x.t.filter((y, i) => x.t[i - 1] !== y); // a title found under two spellings counts once
    }
    // display the spelling with accents if there is one, else the most frequent
    const variants = Object.entries(r.v).sort((a, b) => (b[0] !== nameKeyPlain(b[0])) - (a[0] !== nameKeyPlain(a[0])) || b[1] - a[1]);
    r.n = variants[0][0];
    if (variants.length > 1) r.a = variants.slice(1).map(([n]) => n);
    delete r.v;
  }
  await fs.writeFile(path.join(OUT_DIR, 'riders.json'), JSON.stringify(Object.values(riders)));
  await fs.writeFile(path.join(OUT_DIR, 'search.json'), JSON.stringify(search));
  console.log('summaries: ' + Object.keys(riders).length + ' riders, ' + search.length + ' search entries');
}

const classMeta = () => CLASSES.map(c => ({ key: c.key, short: c.short, names: c.names, labels: c.labels, from: c.from, to: c.to === 9999 ? null : c.to }));
const writeIndex = index => fs.writeFile(path.join(OUT_DIR, 'index.json'), JSON.stringify({ generated: new Date().toISOString(), classes: classMeta(), seasons: index }, null, 1));

async function main() {
  await fs.mkdir(CACHE_DIR, { recursive: true });
  let index = [];
  try { index = JSON.parse(await fs.readFile(path.join(OUT_DIR, 'index.json'), 'utf8')).seasons.filter(s => s.classes); } catch {}
  if (args.includes('--summaries')) return buildSummaries(index); // rebuild riders.json / search.json only

  for (let year = FROM; year <= TO; year++) {
    const entry = index.find(s => s.year === year) || { year, classes: {} };
    for (const cls of CLASSES) {
      if (year < cls.from || year > cls.to || (ONLY && ONLY !== cls.key)) continue;
      const res = await scrapeClass(year, cls);
      if (res) entry.classes[cls.key] = res; else delete entry.classes[cls.key];
    }
    index = index.filter(s => s.year !== year).concat(entry).sort((a, b) => b.year - a.year);
    await writeIndex(index); // after every year, so an interrupted run still leaves a usable index
  }
  await writeIndex(index);
  await buildSummaries(index);
}

main().catch(e => { console.error(e); process.exit(1); });
