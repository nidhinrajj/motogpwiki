// Rider photos from Wikimedia Commons.
//
//   node scraper/images.mjs            (run after scrape.mjs; downloads are cached in cache/img/)
//
// For every rider in site/data/riders.json:
//   1. find the rider's Wikipedia article (from the links in the cached season and race pages),
//   2. ask Wikidata for the rider's Commons category, and Wikipedia for the article's lead photo,
//   3. list the photos in that category (and its per-year subcategories), with date, description and licence,
//   4. pick a photo for every season the rider raced: one from the factory he rode for that year
//      (Honda, Yamaha, ...) and as close to that year as possible; and for the rider page, the latest photo.
// Writes site/data/images.json. Every photo keeps its author and licence, which the site shows.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import * as cheerio from 'cheerio';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), '..');
const CACHE = path.join(ROOT, 'cache');
const IMG_CACHE = path.join(CACHE, 'img');
const DATA = path.join(ROOT, 'site', 'data');
const UA = 'MotoGPWikiBuilder/1.0 (personal educational project; Node.js fetch)';
const sleep = ms => new Promise(r => setTimeout(r, ms));

const nameKey = n => String(n).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim();

// ------------------------------------------------------------ cached API calls
const lastCall = {};
const stats = { requests: 0, limited: 0 };
// --cached: use only what earlier runs downloaded for the Commons categories (the article photos are still fetched)
const CACHED = process.argv.includes('--cached');
let offline = false;
async function api(host, params) {
  const qs = new URLSearchParams({ format: 'json', formatversion: '2', maxlag: '5', ...params }).toString();
  const file = path.join(IMG_CACHE, crypto.createHash('sha1').update(host + qs).digest('hex') + '.json');
  try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch {}
  if (offline) throw new Error('not downloaded yet');
  for (let attempt = 0; attempt < 8; attempt++) {
    const wait = (lastCall[host] || 0) + (host.startsWith("commons") ? 2000 : 1100) - Date.now();
    if (wait > 0) await sleep(wait);
    lastCall[host] = Date.now();
    try {
      const res = await fetch(`https://${host}/w/api.php?${qs}`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
      if (res.status === 429 || res.status >= 500) { stats.limited++; console.log(new Date().toTimeString().slice(0, 8) + '  HTTP ' + res.status + ', waiting ' + (res.headers.get('retry-after') || 10) + ' s'); await sleep(Math.min(+res.headers.get('retry-after') || 10, 60) * 1000); continue; }
      stats.requests++;
      const j = await res.json();
      if (j.error?.code === 'maxlag') { await sleep(5000); continue; }
      await fs.writeFile(file, JSON.stringify(j));
      return j;
    } catch { await sleep(3000 * (attempt + 1)); }
  }
  throw new Error('failed: ' + host + ' ' + qs.slice(0, 200));
}
const chunks = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

// ------------------------------------------------------------ 1. rider → Wikipedia article
async function articleTitles(riders) {
  const wanted = new Map(riders.flatMap(r => [r.n, ...(r.a || [])].map(n => [nameKey(n), r.n])));
  const votes = {}; // rider → { title: count }
  for (const f of await fs.readdir(CACHE)) {
    if (!f.endsWith('.json')) continue;
    let page; try { page = JSON.parse(await fs.readFile(path.join(CACHE, f), 'utf8')); } catch { continue; }
    if (!page.html) continue;
    const $ = cheerio.load(page.html);
    $('table a[href^="/wiki/"]').each((_, a) => {
      const rider = wanted.get(nameKey($(a).text()));
      if (!rider) return;
      const title = decodeURIComponent($(a).attr('href').slice(6).split('#')[0]).replace(/_/g, ' ');
      if (/:/.test(title)) return;
      (votes[rider] ??= {})[title] = (votes[rider][title] || 0) + 1;
    });
  }
  const out = {};
  for (const [rider, v] of Object.entries(votes)) out[rider] = Object.entries(v).sort((a, b) => b[1] - a[1])[0][0];
  return out;
}

// ------------------------------------------------------------ 2. article → Wikidata item, lead photo, Commons category
async function articleInfo(titles) {
  const info = {}; // title (as given) → { title, qid, lead }
  for (const group of chunks([...new Set(titles)], 50)) {
    const j = await api('en.wikipedia.org', { action: 'query', redirects: '1', prop: 'pageprops|pageimages', piprop: 'name', pilicense: 'free', ppprop: 'wikibase_item|disambiguation', titles: group.join('|') });
    const alias = {};
    for (const n of j.query?.normalized || []) alias[n.to] = n.from;
    for (const r of j.query?.redirects || []) alias[r.to] = alias[r.from] || r.from;
    for (const p of j.query?.pages || []) {
      if (p.missing || p.pageprops?.disambiguation !== undefined) continue;
      const rec = { title: p.title, qid: p.pageprops?.wikibase_item || null, lead: p.pageimage || null };
      info[p.title] = rec;
      let a = p.title; while (alias[a]) { info[alias[a]] = rec; a = alias[a]; }
    }
  }
  return info;
}

async function commonsCategories(qids) {
  const out = {};
  for (const group of chunks([...new Set(qids)], 50)) {
    const j = await api('www.wikidata.org', { action: 'wbgetentities', props: 'claims|sitelinks', sitefilter: 'commonswiki', ids: group.join('|') });
    for (const [id, e] of Object.entries(j.entities || {})) {
      // P106 occupation must include motorcycle racer (Q3014296) or racing driver-like roles: skip namesakes
      const cat = e.claims?.P373?.[0]?.mainsnak?.datavalue?.value || e.sitelinks?.commonswiki?.title?.replace(/^Category:/, '') || null;
      const image = e.claims?.P18?.[0]?.mainsnak?.datavalue?.value || null;
      out[id] = { cat, image };
    }
  }
  return out;
}

// ------------------------------------------------------------ 3. photos in a rider's Commons category
const SKIP_FILE = /helmet|helm\b|integralhelm|casco|casque|museu|banderol|banner|pancart|flags?\b|logo|signature|autograph|firma|statue|sculpture|mural|walk of fame|paseo de la fama|museum|museo|collection hall|replica|scale model|\bmodel\b|poster|stamp|coin|number|scooter|grave|tomb|\.(svg|gif|tiff?|pdf|webm|ogv|ogg|mp3|wav)$/i;
const SKIP_CAT = /racing automobiles|automobiles|cars? driven|helmets?|logos?|signatures?|autographs?|statues?|graves?|museum|replicas?|scale models|video|audio|sound|stamps?|teams?$|racing$/i;

async function categoryFiles(cat, surname) {
  const files = new Set();
  const seen = new Set();
  const queue = [[cat, 0]];
  while (queue.length && seen.size < 45 && files.size < 400) {
    const [c, depth] = queue.shift();
    if (seen.has(c)) continue;
    seen.add(c);
    let cont = {};
    do {
      const j = await api('commons.wikimedia.org', { action: 'query', list: 'categorymembers', cmtitle: 'Category:' + c, cmtype: 'file|subcat', cmlimit: '500', ...cont });
      for (const m of j.query?.categorymembers || []) {
        if (m.ns === 6 && !SKIP_FILE.test(m.title)) files.add(m.title);
        // follow per-year / per-decade / per-bike subcategories of this rider (not unrelated ones)
        if (m.ns === 14 && depth < 3) {
          const sub = m.title.replace(/^Category:/, '');
          if (!SKIP_CAT.test(sub) && !/by decade|\d{4}s\b/i.test(sub) && (nameKey(sub).includes(surname) || /\b(by year|in \d{4})\b/i.test(sub))) queue.push([sub, depth + 1]);
        }
      }
      cont = j.continue ? { cmcontinue: j.continue.cmcontinue } : null;
    } while (cont && files.size < 400);
  }
  return [...files];
}

const stripHtml = s => String(s || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/\s+/g, ' ').trim();
const FREE = /^(cc|public domain|pd|cc0|gfdl|attribution|free art|fal)/i;

async function fileInfo(titles) {
  const out = {};
  for (const group of chunks(titles, 50)) {
    const j = await api('commons.wikimedia.org', { action: 'query', prop: 'imageinfo|categories', clshow: '!hidden', cllimit: 'max', iiprop: 'url|extmetadata|size|mime', iiurlwidth: '360', iiextmetadatafilter: 'DateTimeOriginal|ImageDescription|Artist|LicenseShortName|Credit', titles: group.join('|') });
    for (const p of j.query?.pages || []) {
      const ii = p.imageinfo?.[0];
      if (!ii || !/^image\/(jpeg|png)$/.test(ii.mime) || ii.width < 300 || ii.height < 300) continue;
      const m = ii.extmetadata || {};
      const licence = stripHtml(m.LicenseShortName?.value);
      if (!FREE.test(licence)) continue;
      const cats = (p.categories || []).map(c => c.title.replace(/^Category:/, ''));
      const desc = stripHtml(m.ImageDescription?.value).slice(0, 300);
      const yearOf = s => +(String(s || '').match(/\b(19[4-9]\d|20[0-3]\d)\b/)?.[1] || 0);
      const year = yearOf(p.title) || yearOf(cats.find(c => /\bin (19|20)\d\d\b/.test(c))) || yearOf(stripHtml(m.DateTimeOriginal?.value)) || 0;
      out[p.title] = {
        file: p.title.replace(/^File:/, ''),
        thumb: ii.thumburl, page: ii.descriptionurl,
        artist: stripHtml(m.Artist?.value).slice(0, 100) || 'Unknown author',
        licence, year, portrait: ii.height >= ii.width * 1.05,
        text: (p.title + ' ' + desc + ' ' + cats.join(' ')).toLowerCase(),
        own: (p.title + ' ' + desc).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase(),
        desc: desc.slice(0, 160),
      };
    }
  }
  return out;
}

// ------------------------------------------------------------ 4. which factory a rider rode for, per season
async function seasonBikes(riders, index) {
  const bikes = {}; // rider → { 'cls/year': 'Honda RC211V' }
  const keyOf = new Map(riders.flatMap(r => [r.n, ...(r.a || [])].map(n => [nameKey(n), r.n])));
  for (const s of index.seasons) {
    for (const cls of Object.keys(s.classes)) {
      let d; try { d = JSON.parse(await fs.readFile(path.join(DATA, cls, s.year + '.json'), 'utf8')); } catch { continue; }
      const put = (name, bike) => {
        if (!name || !bike) return;
        for (const n of String(name).split(/\s*\/\s*|,\s+/)) {
          const r = keyOf.get(nameKey(n));
          if (r) (bikes[r] ??= {})[`${cls}/${s.year}`] ||= bike;
        }
      };
      d.standings.forEach(r => put(r.rider, r.bike));
      d.entries.forEach(e => put(e.rider, [e.constructor, e.motorcycle, e.team].filter(Boolean).join(' ')));
      d.races.forEach(r => (r.results || []).forEach(x => put(x.rider, [x.constructor, x.team].filter(Boolean).join(' '))));
      if (d.champion) put(d.champion.rider, d.champion.bike || d.champion.constructor);
    }
  }
  return bikes;
}

// "Repsol Honda Team Honda RC213V" → ['honda']; known makes come from the data itself
function makesIn(text, makes) {
  const t = nameKey(text);
  return makes.filter(m => new RegExp(`\\b${m}\\b`).test(t));
}

// ------------------------------------------------------------ main
async function main() {
  await fs.mkdir(IMG_CACHE, { recursive: true });
  let riders = JSON.parse(await fs.readFile(path.join(DATA, 'riders.json'), 'utf8'));
  const only = process.argv.find(a => a.startsWith('--only='))?.slice(7).split(',');
  if (only) riders = riders.filter(r => only.includes(r.n));
  const index = JSON.parse(await fs.readFile(path.join(DATA, 'index.json'), 'utf8'));

  const titles = await articleTitles(riders);
  console.log(`articles: ${Object.keys(titles).length} of ${riders.length} riders have a linked Wikipedia article`);
  const info = await articleInfo(Object.values(titles));
  const qids = Object.values(info).map(i => i.qid).filter(Boolean);
  const cats = await commonsCategories(qids);
  console.log(`wikidata: ${Object.values(cats).filter(c => c.cat).length} riders have a Commons category`);

  const bikes = await seasonBikes(riders, index);
  const makeCount = {};
  for (const b of Object.values(bikes)) for (const v of Object.values(b)) { const w = nameKey(v).split(' ')[0]; if (w.length > 2) makeCount[w] = (makeCount[w] || 0) + 1; }
  const makes = Object.entries(makeCount).filter(([, n]) => n >= 3).map(([m]) => m).filter(m => !/^(team|racing|moto|motor|scuderia|equipe|the|privateer|private)$/.test(m));

  const files = []; const fileIdx = new Map();
  const addFile = f => { if (!fileIdx.has(f.file)) { fileIdx.set(f.file, files.length); files.push([f.file, f.thumb.split('?')[0], f.artist, f.licence, f.year || null, f.desc]); } return fileIdx.get(f.file); };
  const officialName = x => 'File:' + x.replace(/_/g, ' ');
  const leadNames = [...new Set(Object.values(info).flatMap(a => [a.lead, cats[a.qid]?.image]).filter(Boolean).map(officialName))].sort();
  const leadMeta = await fileInfo(leadNames);
  console.log('article photos: ' + Object.keys(leadMeta).length + ' of ' + leadNames.length + ' usable');
  if (CACHED) offline = true;
  const out = {};
  let withCat = 0; const catTotal = riders.filter(r => cats[info[titles[r.n]]?.qid]?.cat).length;
  let done = 0, withPhotos = 0, seasonMatched = 0, seasonTotal = 0;

  for (const r of riders) {
    done++;
    const art = info[titles[r.n]];
    if (!art) continue;
    const wd = art.qid ? cats[art.qid] : null;
    const surname = nameKey(r.n).split(' ').at(-1);
    let names = [];
    if (wd?.cat && ++withCat % 25 === 0) console.log(new Date().toTimeString().slice(0, 8) + '  ' + withCat + ' of ' + catTotal + ' riders with a Commons category done (' + stats.requests + ' requests, rate-limited ' + stats.limited + 'x)');
    try {
      let meta = [];
      try {
        if (wd?.cat) names = await categoryFiles(wd.cat, surname);
        for (const extra of [art.lead, wd?.image]) if (extra && !names.includes(officialName(extra))) names.push(officialName(extra));
        if (names.length) meta = Object.values(await fileInfo(names));
      } catch (e) { if (!CACHED) throw e; }
      for (const extra of [art.lead, wd?.image]) {
        const m = extra && leadMeta[officialName(extra)];
        if (m && !meta.some(x => x.file === m.file)) meta.push(m);
      }
      if (!meta.length) continue;
      // the photo must be of this rider: named in the file name, description or categories,
      // unless it is the article's own lead photo / Wikidata image
      const official = new Set([art.lead, wd?.image].filter(Boolean).map(x => x.replace(/_/g, ' ')));
      const photos = meta.filter(m => official.has(m.file) || m.text.normalize('NFD').replace(/\p{M}/gu, '').includes(surname));
      if (!photos.length) continue;
      withPhotos++;

      // rider page: the latest dated photo, preferring portrait-shaped and the article's own choice on ties
      const ranked = [...photos].sort((a, b) => (b.own.includes(surname) - a.own.includes(surname)) || (b.year - a.year) || (official.has(b.file) - official.has(a.file)) || (b.portrait - a.portrait));
      const rec = { p: addFile(ranked[0]), s: {} };

      // each season: same factory first, then nearest year; never a photo showing a different factory
      for (const [key, bike] of Object.entries(bikes[r.n] || {})) {
        const year = +key.split('/')[1];
        seasonTotal++;
        const want = makesIn(bike, makes);
        let best = null, bestScore = -Infinity;
        for (const p of photos) {
          const has = makesIn(p.text, makes);
          const factory = want.length && want.some(m => has.includes(m));
          const other = has.length && !factory;
          if (other || !p.year && !factory) continue;
          const dist = p.year ? Math.abs(p.year - year) : 6;
          if (dist > (factory ? 4 : 1)) continue; // an undated or other-year photo only if it shows the right bike
          const score = (factory ? 100 : 0) - dist * 5 + (p.year === year ? 3 : 0) + (p.own.includes(surname) ? 8 : 0);
          if (score > bestScore) { best = p; bestScore = score; }
        }
        if (best) { rec.s[key] = addFile(best); seasonMatched++; }
      }
      out[r.n] = rec;
    } catch (e) { console.warn(r.n + ': ' + e.message); }
    if (done % 250 === 0) console.log(`  ${done}/${riders.length} riders checked, ${withPhotos} with photos`);
    if (!only && wd?.cat && withCat % 25 === 0) await fs.writeFile(path.join(DATA, 'images.json'), JSON.stringify({ files, riders: out })); // partial results while it runs
  }
  if (only) { console.log(JSON.stringify(out, null, 1).slice(0, 3000)); console.log(files.map((f, i) => i + ' ' + f[4] + ' ' + f[0]).join('\n')); return; }
  await fs.writeFile(path.join(DATA, 'images.json'), JSON.stringify({ files, riders: out }));
  console.log(`images: ${withPhotos} riders with photos, ${files.length} photos; ${seasonMatched} of ${seasonTotal} rider-seasons matched to a photo of that year or factory`);
}

main().catch(e => { console.error(e); process.exit(1); });
