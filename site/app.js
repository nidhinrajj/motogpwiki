// MotoGP Wiki — single-page app reading the JSON produced by scraper/scrape.mjs
//
// Data:   data/index.json            every year, with a summary per class, plus the class list
//         data/<class>/<year>.json   one season of one class
//         data/riders.json           career numbers per rider and class (for Riders + search)
//         data/search.json           every season and race, for search
// Routes: #/  #/era/<era>
//         #/season/<year>[/<class>][/<tab>]
//         #/race/<year>/<class>/<round>
//         #/champions[/<class>]  #/riders[/<class>]  #/rider/<name>
'use strict';

const app = document.getElementById('app');
const cache = { index: null, seasons: {}, riders: null, search: null };

// ------------------------------------------------------------ classes
// Filled from data/index.json: premier (500cc → MotoGP), 350cc, intermediate (250cc → Moto2),
// lightweight (125cc → Moto3), 50cc-80cc, sidecar, motoe. Names change over time; keys don't.
let CLASSES = [];
const classDef = key => CLASSES.find(c => c.key === key) || CLASSES[0];
const isClass = key => CLASSES.some(c => c.key === key);
const classLabel = (key, y) => { const c = classDef(key); return c.labels.filter(([from]) => +y >= from).at(-1)?.[1] || c.labels[0][1]; };
const classYears = c => `${c.from}–${c.to ?? ''}`;

// ------------------------------------------------------------ utilities
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const slug = s => encodeURIComponent(s);
// A linkable rider name: a full name, not "Unknown" or a lone surname (old sidecar results list surnames only).
const isRider = name => !!name && /\s/.test(name.trim()) && !/^(unknown|n\/a)$/i.test(name.trim());
// Sidecar crews are written "Driver / Passenger": link each person.
const splitNames = n => String(n || '').split(/\s*\/\s*/).map(x => x.trim()).filter(Boolean);
const riderLink = name => !name ? '—' : splitNames(name).map(n => isRider(n) ? `<a class="link" href="#/rider/${slug(n)}">${esc(n)}</a>` : `<span class="${/^unknown$/i.test(n) ? 'muted' : ''}">${esc(n)}</span>`).join(' / ');
// Articles spell some names with and without accents ("Angel Nieto" / "Ángel Nieto"): compare without them.
const nameKey = n => String(n).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim();
const hasRider = (field, name) => splitNames(field).flatMap(n => n.split(/,\s+/)).some(n => nameKey(n) === nameKey(name));
const flag = f => f ? `<span class="flag" title="${esc(f)}">${esc(countryCode(f))}</span>` : '';
const badge = (key, year) => `<span class="badge badge-${key}">${esc(year ? classLabel(key, year) : classDef(key).short)}</span>`;
const shortName = n => (n || '').replace(/ motorcycle Grand Prix$/i, ' GP').replace(/ Grand Prix$/i, ' GP');
const placeClass = p => ['1', '2', '3'].includes(String(p)) ? `p${p}` : '';

const CODES = { Italy: 'ITA', Spain: 'ESP', Australia: 'AUS', 'United States': 'USA', Japan: 'JPN', France: 'FRA', 'United Kingdom': 'GBR', Germany: 'GER', Portugal: 'POR', 'South Africa': 'RSA', Brazil: 'BRA', Netherlands: 'NED', 'Czech Republic': 'CZE', Czechia: 'CZE', Malaysia: 'MAL', Qatar: 'QAT', Argentina: 'ARG', Austria: 'AUT', Thailand: 'THA', Indonesia: 'INA', India: 'IND', Turkey: 'TUR', China: 'CHN', 'San Marino': 'RSM', Switzerland: 'SUI', Belgium: 'BEL', Finland: 'FIN', Hungary: 'HUN', Kazakhstan: 'KAZ', 'South Korea': 'KOR', Colombia: 'COL', Canada: 'CAN', 'West Germany': 'FRG', 'East Germany': 'GDR', Yugoslavia: 'YUG', Czechoslovakia: 'TCH', 'Soviet Union': 'URS', Ireland: 'IRL', 'Republic of Ireland': 'IRL', Rhodesia: 'RHO', Denmark: 'DEN', Norway: 'NOR', Uruguay: 'URU', Chile: 'CHI', Poland: 'POL', 'New Zealand': 'NZL', Sweden: 'SWE', Venezuela: 'VEN', Luxembourg: 'LUX', Slovakia: 'SVK', Slovenia: 'SLO', Estonia: 'EST', Philippines: 'PHI', Vietnam: 'VIE' };
const countryCode = c => CODES[c] || c.slice(0, 3).toUpperCase();

async function getJSON(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.json();
}
async function getIndex() {
  if (!cache.index) { cache.index = await getJSON('data/index.json'); CLASSES = cache.index.classes; }
  return cache.index;
}
async function getSeason(cls, y) { return cache.seasons[`${cls}/${y}`] ??= await getJSON(`data/${cls}/${y}.json`); }
async function getRiders() { return cache.riders ??= await getJSON('data/riders.json'); }
async function getSearch() { return cache.search ??= await getJSON('data/search.json'); }

// ------------------------------------------------------------ photos (Wikimedia Commons, see scraper/images.mjs)
// images.json: { files: [[file, thumbPath, author, licence, year, description]], riders: { name: { p: latest, s: { '<class>/<year>': photo } } } }
async function getImages() {
  if (cache.images === undefined) {
    try {
      const j = await getJSON('data/images.json');
      cache.images = { files: j.files, map: new Map(Object.entries(j.riders).map(([n, r]) => [nameKey(n), r])) };
    } catch { cache.images = null; } // the site works without photos
  }
  return cache.images;
}
const usedPhotos = new Set(); // photos on the current page, for the credits list
const commonsPage = file => 'https://commons.wikimedia.org/wiki/File:' + encodeURIComponent(file.replace(/ /g, '_'));
// key: '<class>/<year>' for the photo from that season (that year's factory), or 'profile' for the latest one
function photo(name, key, size = 'sm') {
  const im = cache.images;
  const rec = im && name ? im.map.get(nameKey(name)) : null;
  const idx = rec ? (key === 'profile' ? rec.p : rec.s[key]) : null;
  if (idx == null) return size === 'sm' ? '' : '';
  const [file, thumb, author, licence, year, desc] = im.files[idx];
  usedPhotos.add(idx);
  const credit = `${author} · ${licence}`;
  // thumbnails are stored as a full URL (tracking parameters dropped) or as a path under upload.wikimedia.org
  const src = /^https?:/.test(thumb) ? thumb.split('?')[0] : 'https://upload.wikimedia.org/wikipedia/commons/thumb/' + thumb;
  const img = `<img class="rp rp-${size}" src="${esc(src)}" alt="${esc(name)}${year ? ', ' + year : ''}" title="${esc(desc || file)}${year ? ` (${year})` : ''} — Photo: ${esc(credit)}" loading="lazy" decoding="async">`;
  if (size === 'sm') return img;
  return `<figure class="rp-fig rp-fig-${size}"><a href="${commonsPage(file)}" target="_blank" rel="noopener">${img}</a><figcaption>${year ? `${year} · ` : ''}${esc(author)} · ${esc(licence)}</figcaption></figure>`;
}
// URL of a rider's photo for a season (for the home page collage)
function photoSrc(name, key) {
  const im = cache.images;
  const rec = im && name ? im.map.get(nameKey(name)) : null;
  const idx = rec ? (key === 'profile' ? rec.p : rec.s[key]) : null;
  if (idx == null) return null;
  usedPhotos.add(idx);
  const thumb = im.files[idx][1];
  return /^https?:/.test(thumb) ? thumb.split('?')[0] : 'https://upload.wikimedia.org/wikipedia/commons/thumb/' + thumb;
}
const photos = (field, key, size) => splitNames(field).map(n => photo(n, key, size)).join('');
function photoCredits() {
  if (!usedPhotos.size || !cache.images) return '';
  return `<details class="credits body-6"><summary class="title-4"><i class="ph ph-camera" aria-hidden="true"></i>Photo credits (${usedPhotos.size})</summary><ul>${[...usedPhotos].map(i => {
    const [file, , author, licence, year] = cache.images.files[i];
    return `<li><a href="${commonsPage(file)}" target="_blank" rel="noopener">${esc(file)}</a>${year ? ` (${year})` : ''}: ${esc(author)}, ${esc(licence)}</li>`;
  }).join('')}</ul><p class="muted">Photos from Wikimedia Commons, used under the licences shown. Click a photo or a file name for its full licence and details.</p></details>`;
}
const yearsWith = (idx, cls) => idx.seasons.filter(s => s.classes?.[cls]);

function table(headers, rows, cls = '') {
  return `<div class="table-wrap"><table class="${cls}"><thead><tr>${headers.map(h => `<th class="${/^(pts|points|wins|podiums|titles|starts|laps|grid|#|no\.|poles)$/i.test(h) ? 'num' : ''}">${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}
const icon = (name, label) => `<i class="ph ph-${name}"${label ? ` aria-label="${esc(label)}"` : ' aria-hidden="true"'}></i>`;
const sourceLine = src => src ? `<p class="source body-6">${icon('book-open-text')}<span>Source: <a href="${esc(src.url)}" target="_blank" rel="noopener">“${esc(src.title)}” on Wikipedia</a> (CC BY-SA 4.0)</span></p>` : '';
const note = (text, ic = 'info') => `<div class="note body-6">${icon(ic)}<p>${text}</p></div>`;
const crumbs = items => `<nav class="crumbs body-6" aria-label="Breadcrumb">${items.map((x, i) => (i ? icon('caret-right') : '') + (x[1] ? `<a href="${x[1]}">${esc(x[0])}</a>` : `<span aria-current="page">${esc(x[0])}</span>`)).join('')}</nav>`;
const classTabs = (current, hrefFor, keys = CLASSES.map(c => c.key), year, extra = '') =>
  `<div class="class-switch" role="navigation" aria-label="Classes">${extra}${keys.map(k => `<a class="pill button-sm ${k === current ? 'active' : ''}" ${k === current ? 'aria-current="page"' : ''} href="${hrefFor(k)}">${year ? esc(classLabel(k, year)) : `${esc(classDef(k).short)} <small>${esc(classDef(k).names === classDef(k).short ? classYears(classDef(k)) : classDef(k).names)}</small>`}</a>`).join('')}</div>`;
const tabBar = (items, current, hrefFor) => `<div class="tabs" role="tablist">${items.map(([k, l]) => `<a class="tab button-sm ${k === current ? 'active' : ''}" role="tab" aria-selected="${k === current}" href="${hrefFor(k)}">${l}</a>`).join('')}</div>`;

const ERAS = [
  { key: 'all', label: 'All years', test: () => true },
  { key: 'modern', label: '2012 – today', test: y => y >= 2012 },
  { key: 'motogp', label: '2002 – 2011', test: y => y >= 2002 && y < 2012 },
  { key: 'late500', label: '1983 – 2001', test: y => y >= 1983 && y < 2002 },
  { key: 'early', label: '1949 – 1982', test: y => y < 1983 },
];
// Finishing positions that scored points, by year (championship scoring systems).
const pointsPlaces = y => (y <= 1949 ? 5 : y <= 1968 ? 6 : y <= 1987 ? 10 : y <= 1991 ? 15 : y === 1992 ? 10 : 15);

// ------------------------------------------------------------ pages
async function homePage(era = 'all') {
  const idx = await getIndex();
  const eraDef = ERAS.find(e => e.key === era) || ERAS[0];
  const all = idx.seasons;
  const seasons = all.filter(s => eraDef.test(s.year));
  const totalRaces = all.reduce((a, s) => a + Object.values(s.classes || {}).reduce((b, c) => b + (c.rounds || 0), 0), 0);
  const champs = new Set(all.flatMap(s => Object.values(s.classes || {}).flatMap(c => splitNames(c.champion?.rider))).filter(Boolean));
  const latest = all[0], first = all.at(-1);

  // hero visual: the most recent premier class champions that have a photo from their title season
  const collage = [], seen = new Set();
  for (const s of all) {
    const c = s.classes.premier?.champion;
    if (!c || seen.has(c.rider)) continue;
    const src = photoSrc(c.rider, `premier/${s.year}`);
    if (!src) continue;
    seen.add(c.rider);
    collage.push({ name: c.rider, year: s.year, src });
    if (collage.length === 4) break;
  }

  // tagline: from the first champion's bike to the latest one's, built from the data
  const fc = first.classes.premier?.champion, lc = latest.classes.premier?.champion;
  const bikeOf = (s, c) => (c?.bike || s.classes.premier?.constructorChampion || '').split(' ')[0];
  const poss = n => n + (/s$/.test(n) ? '’' : '’s');
  const tagline = fc && lc
    ? `From ${poss(fc.rider)} ${bikeOf(first, fc)} in ${first.year} to ${poss(lc.rider)} ${bikeOf(latest, lc)} in ${latest.year}. ${all.length} seasons and ${totalRaces.toLocaleString()} races, all in one place.`
    : `${all.length} seasons and ${totalRaces.toLocaleString()} races, all in one place.`;

  return `
  <section class="hero hero-home">
    <div class="hero-copy">
      <p class="kicker caption-3">${icon('flag-checkered')}Grand Prix motorcycle racing since ${first.year}</p>
      <h1 class="heading-1 grad"><span class="line">Every Grand Prix season,</span> <span class="line">every class, every race</span></h1>
      <p class="body-3">Calendars, results, standings, champions and rider photos for all ${CLASSES.length} World Championship classes, from the first 500cc season to the current MotoGP grid. Compiled from Wikipedia.</p>
      <div class="actions">
        <a class="btn btn-primary button-md" href="#/season/${latest.year}">Explore the ${latest.year} season ${icon('arrow-right')}</a>
        <span class="proof caption-1">${all.length} seasons · ${totalRaces.toLocaleString()} races · ${champs.size} world champions</span>
      </div>
    </div>
    ${collage.length >= 2 ? `<div class="hero-visual" aria-label="Recent MotoGP world champions">${collage.map(c => `
      <figure><a href="#/season/${c.year}/premier"><img src="${esc(c.src)}" alt="${esc(c.name)}, ${c.year} world champion" loading="eager" decoding="async"></a>
        <figcaption class="caption-5"><b class="caption-3">${esc(c.name)}</b>${c.year} champion</figcaption></figure>`).join('')}
    </div>` : ''}
  </section>

  <section class="tagline" aria-label="About this archive">
    <p class="heading-2">${tagline.split(' ').map(w => `<span class="w">${esc(w)}</span>`).join(' ')}</p>
  </section>

  <section class="section" aria-labelledby="browse">
    <div class="section-head"><h2 id="browse">Browse by season</h2><span class="muted body-6">${seasons.length} seasons${eraDef.key === 'all' ? '' : ` · ${esc(eraDef.label)}`}</span></div>
    ${tabBar(ERAS.map(e => [e.key, e.label]), eraDef.key, k => `#/era/${k}`)}
    <div class="grid">
      ${seasons.map(s => `
        <article class="card season-card">
          <a class="year heading-5 num-font" href="#/season/${s.year}"><span>${s.year}</span>${icon('arrow-right')}</a>
          ${CLASSES.filter(c => s.classes?.[c.key]).map(c => {
            const x = s.classes[c.key];
            return `<a class="champ-line body-6" href="#/season/${s.year}/${c.key}">${badge(c.key, s.year)}<span>${x.champion ? esc(x.champion.rider) : '<span class="muted">No champion recorded</span>'}</span></a>`;
          }).join('')}
        </article>`).join('')}
    </div>
  </section>`;
}

function resultClass(v, year) {
  const main = String(v).split('|')[0].trim();
  if (!main) return 'r-empty';
  if (main === '1') return 'r-1';
  if (main === '2') return 'r-2';
  if (main === '3') return 'r-3';
  const n = parseInt(main, 10);
  if (!isNaN(n)) return n <= pointsPlaces(+year) ? 'r-pts' : 'r-nopts';
  if (/^(ret|nc)/i.test(main)) return 'r-ret';
  if (/^(dns|dnq|dsq|exc|wd|dnp|c)/i.test(main)) return 'r-dns';
  return 'r-empty';
}

async function seasonPage(year, cls = 'premier', tab = 'races') {
  const idx = await getIndex();
  const yearEntry = idx.seasons.find(x => x.year === +year);
  if (!yearEntry?.classes?.[cls]) return notFound();
  const s = await getSeason(cls, year);
  const name = s.className || classLabel(cls, year);
  const list = yearsWith(idx, cls);
  const i = list.findIndex(x => x.year === +year);
  const newer = list[i - 1], older = list[i + 1];
  const champ = s.standings[0] || s.champion;
  const raced = s.races.filter(r => !r.cancelled && !r.noRace);
  const winners = {};
  raced.forEach(r => [r.winner, r.winner2].forEach(w => w && (winners[w] = (winners[w] || 0) + 1)));
  const topWinners = Object.entries(winners).sort((a, b) => b[1] - a[1]);
  const base = `#/season/${year}/${cls}`;

  const tabs = [['races', 'Calendar & results'], ['standings', "Riders' standings"], ['constructors', 'Constructors'], ['entries', 'Teams & riders'], ['summary', 'Season summary']];
  let body = '';
  if (tab === 'races') {
    body = s.races.length ? table(['Rd', 'Date', 'Grand Prix', 'Circuit', 'Pole', 'Fastest lap', 'Winner', 'Team / bike', ''],
      s.races.map(r => `<tr class="${r.cancelled ? 'cancelled' : r.noRace ? 'no-race' : ''}">
        <td class="pos">${r.round}</td><td>${esc(r.date || '')}</td>
        <td><a class="link" href="#/race/${year}/${cls}/${r.round}">${esc(shortName(r.name))}</a>${flag(r.country)}</td>
        <td class="wrap">${esc(r.circuit || '')}</td>
        <td>${riderLink(r.pole)}</td><td>${riderLink(r.fastestLap)}</td>
        <td>${r.raceCancelled ? '<span class="muted">Race cancelled</span>' : r.noRace ? `<span class="muted">No ${esc(name)} race</span>` : `${photos(r.winner, `${cls}/${year}`)}<b>${riderLink(r.winner)}</b>${flag(r.winnerFlag)}${r.winner2 ? `<br><span class="muted">Race 2:</span> ${photos(r.winner2, `${cls}/${year}`)}<b>${riderLink(r.winner2)}</b>` : ''}`}</td>
        <td>${esc(r.team || r.constructor || r.results?.[0]?.constructor || '')}</td>
        <td>${r.noRace ? '' : `<a class="link" href="#/race/${year}/${cls}/${r.round}">Details →</a>`}</td></tr>`))
      : `<div class="note body-6"><i class="ph ph-info" aria-hidden="true"></i><p>Wikipedia does not record the individual ${esc(name)} races of ${year}${champ ? '; the champion comes from the list of world champions' : ''}.</p></div>`;
  } else if (tab === 'standings') {
    // Round columns follow the races this class actually ran (only when the counts match:
    // some old tables leave out non-championship or unreported rounds)
    let heldRaces = s.races.filter(r => !r.noRace && !r.cancelled);
    if (heldRaces.length !== s.roundCodes.length) heldRaces = [];
    body = s.standings.length ? table(['Pos', 'Rider', 'Bike', ...s.roundCodes, 'Pts'],
      s.standings.map(r => `<tr class="${placeClass(r.pos)}">
        <td class="pos">${esc(r.pos)}</td><td class="who-cell">${photos(r.rider, `${cls}/${year}`)}${riderLink(r.rider)}${flag(r.flag)}</td><td>${esc(r.bike || '')}</td>
        ${r.results.map((v, k) => { const [m, sup] = String(v).split('|'); const race = heldRaces[k]; return `<td class="res ${resultClass(v, year)}" title="${esc(race ? shortName(race.name) : s.roundCodes[k])}${sup ? ' · ' + esc(sup) : ''}">${esc(m)}${sup ? `<sup>${esc(sup)}</sup>` : ''}</td>`; }).join('')}
        <td class="num"><b>${r.points ?? ''}</b></td></tr>`), 'matrix') +
      `<div class="legend"><span><i class="r-1"></i>Win</span><span><i class="r-2"></i>2nd</span><span><i class="r-3"></i>3rd</span><span><i class="r-pts"></i>Points</span><span><i class="r-nopts"></i>No points</span><span><i class="r-ret"></i>Retired / not classified</span><span><i class="r-dns"></i>DNS / DNQ / DSQ</span><span>Superscript: sprint position, P = pole, F = fastest lap</span></div>`
      : `<div class="note body-6"><i class="ph ph-info" aria-hidden="true"></i><p>Wikipedia has no standings table for the ${year} ${esc(name)} season.${s.champion ? ` Champion: ${riderLink(s.champion.rider)}${s.champion.bike ? ` (${esc(s.champion.bike)})` : ''}.` : ''}</p></div>`;
  } else if (tab === 'constructors') {
    body = s.constructors.length ? table(['Pos', 'Constructor', 'Points'], s.constructors.map(c => `<tr class="${placeClass(c.pos)}"><td class="pos">${esc(c.pos)}</td><td>${esc(c.name)}</td><td class="num">${c.points ?? ''}</td></tr>`))
      : `<div class="note body-6"><i class="ph ph-info" aria-hidden="true"></i><p>Wikipedia has no constructors' standings table for this season.${s.constructorChampion ? ` Constructors' champion: <b>${esc(s.constructorChampion)}</b> (from Wikipedia's <a class="link" href="https://en.wikipedia.org/wiki/List_of_Grand_Prix_motorcycle_racing_World_Constructors%27_Champions" target="_blank" rel="noopener">list of constructors' champions</a>).` : ''}</p></div>`;
  } else if (tab === 'entries') {
    body = s.entries.length ? table(['Team', 'Constructor', 'Motorcycle', 'No.', 'Rider', 'Rounds'],
      s.entries.map(e => `<tr><td>${esc(e.team)}</td><td>${esc(e.constructor || '')}</td><td>${esc(e.motorcycle || '')}</td><td class="num">${esc(e.number || '')}</td><td class="who-cell">${photos(e.rider, `${cls}/${year}`)}${riderLink(e.rider)}${flag(e.flag)}</td><td class="wrap">${esc(e.rounds || '')}</td></tr>`))
      : '<div class="note body-6"><i class="ph ph-info" aria-hidden="true"></i><p>Wikipedia has no entry list for this season.</p></div>';
  } else if (tab === 'summary') {
    body = (s.summary.length ? s.summary : ['No season summary section on Wikipedia.']).map(p => `<p>${esc(p)}</p>`).join('');
  }

  return `
  ${crumbs([['Seasons', '#/'], [String(year), `#/season/${year}`], [name]])}
  ${classTabs(cls, k => `#/season/${year}/${k}/${tab}`, CLASSES.map(c => c.key).filter(k => yearEntry.classes[k]), year)}
  <section class="hero">
    <div class="hero-copy">
      <p class="kicker caption-3">${icon('flag-checkered')}${esc(name)} · ${raced.length || 'no'} race${raced.length === 1 ? '' : 's'} recorded</p>
      <h1>${year} ${esc(name)} World ${cls === 'motoe' && year < 2023 ? 'Cup' : 'Championship'}</h1>
      ${s.intro.slice(0, 2).map(p => `<p class="body-3">${esc(p)}</p>`).join('')}
      <div class="stats">
        <div class="stat"><b class="heading-6">${champ ? riderLink(champ.rider) : '—'}</b><span>${cls === 'sidecar' ? 'Champion crew' : 'Riders’ champion'}${champ?.points != null ? ` · ${champ.points} pts` : ''}</span></div>
        <div class="stat"><b class="heading-6">${esc(s.constructors[0]?.name || s.constructorChampion || '—')}</b><span>Constructors’ champion</span></div>
        <div class="stat"><b class="heading-6 num-font">${raced.length || '—'}</b><span>Races recorded</span></div>
        <div class="stat"><b class="heading-6 num-font">${Object.keys(winners).length || '—'}</b><span>Different winners</span></div>
      </div>
      ${topWinners.length ? `<div class="chips caption-1">${topWinners.map(([n, c]) => `<span class="chip">${esc(n)} <b>× ${c}</b></span>`).join('')}</div>` : ''}
    </div>
    ${champ ? `<div class="hero-photos">${photos(champ.rider, `${cls}/${year}`, 'lg')}</div>` : ''}
  </section>
  ${tabBar(tabs, tab, k => `${base}/${k}`)}
  ${body}
  ${sourceLine(s.source)}
  ${s.championSource ? `<p class="source body-6">${icon('trophy')}<span>Champion from <a href="${esc(s.championSource.url)}" target="_blank" rel="noopener">“${esc(s.championSource.title)}” on Wikipedia</a></span></p>` : ''}
  <nav class="pager title-4" aria-label="Other seasons">
    ${older ? `<a href="#/season/${older.year}/${cls}/${tab}">${icon('arrow-left')}${older.year} ${esc(classLabel(cls, older.year))}</a>` : '<span></span>'}
    ${newer ? `<a href="#/season/${newer.year}/${cls}/${tab}">${newer.year} ${esc(classLabel(cls, newer.year))}${icon('arrow-right')}</a>` : '<span></span>'}
  </nav>`;
}

function classification(rows, title, key) {
  if (!rows?.length) return '';
  const hasTeam = rows.some(r => r.team);
  return `<h2>${title}</h2>` + table(['Pos', 'No.', 'Rider', ...(hasTeam ? ['Team'] : []), 'Bike', 'Laps', 'Time / Retired', 'Grid', 'Points'],
    rows.map(r => `<tr class="${placeClass(r.pos)}"><td class="pos">${esc(r.pos)}</td><td class="num">${esc(r.number || '')}</td><td class="who-cell">${photos(r.rider, key)}${riderLink(r.rider)}${flag(r.flag)}</td>${hasTeam ? `<td>${esc(r.team || '')}</td>` : ''}<td>${esc(r.constructor || '')}</td><td class="num">${esc(r.laps || '')}</td><td>${esc(r.time || '')}</td><td class="num">${esc(r.grid || '')}</td><td class="num">${esc(r.points || '')}</td></tr>`));
}

// The same meeting in the other classes: matched by race article, else by round + name.
async function sameMeeting(year, cls, race) {
  const idx = await getIndex();
  const entry = idx.seasons.find(x => x.year === +year);
  const out = [];
  for (const c of CLASSES) {
    if (!entry?.classes?.[c.key]) continue;
    if (c.key === cls) { out.push({ key: c.key, round: race.round, current: true }); continue; }
    const s = await getSeason(c.key, year);
    const m = s.races.find(r => race.page && r.page === race.page) || s.races.find(r => r.round === race.round && shortName(r.name) === shortName(race.name));
    if (m && !m.noRace) out.push({ key: c.key, round: m.round });
  }
  return out;
}

async function racePage(year, cls, round) {
  const s = await getSeason(cls, year);
  const name = s.className || classLabel(cls, year);
  const idx = s.races.findIndex(r => r.round === +round);
  const r = s.races[idx];
  if (!r) return notFound();
  const held = s.races.filter(x => !x.noRace);
  const hi = held.indexOf(r);
  const prev = held[hi - 1], next = held[hi + 1];
  const podium = (r.results || []).filter(x => ['1', '2', '3'].includes(x.pos)).sort((a, b) => a.pos - b.pos);
  const order = [podium[1], podium[0], podium[2]];
  const info = { ...(r.info || {}) };
  const siblings = await sameMeeting(year, cls, r);
  return `
  ${crumbs([['Seasons', '#/'], [`${year} ${name}`, `#/season/${year}/${cls}`], [`Round ${r.round}`]])}
  ${siblings.length > 1 ? `<div class="class-switch" aria-label="Classes at this meeting">${siblings.map(x => `<a class="pill button-sm ${x.current ? 'active' : ''}" href="#/race/${year}/${x.key}/${x.round}">${esc(classLabel(x.key, year))}</a>`).join('')}</div>` : ''}
  <header class="page-head">
    <p class="kicker caption-3">${icon('flag-checkered')}${esc(name)} · Round ${r.round}${r.date || info.Date ? ` · ${esc(r.date || info.Date)}` : ''}</p>
    <h1>${year} ${esc(shortName(r.name).replace(/ GP$/, ' Grand Prix'))}</h1>
    ${r.circuit || info.Location ? `<p class="body-3">${esc(info.Location || r.circuit)}</p>` : ''}
  </header>
  ${r.cancelled ? '<div class="note body-6"><i class="ph ph-info" aria-hidden="true"></i><p>This round was on the calendar but did not take place.</p></div>' : ''}
  ${r.noRace ? `<div class="note body-6"><i class="ph ph-info" aria-hidden="true"></i><p>There was no ${esc(name)} race at this meeting.</p></div>` : ''}
  <div class="layout">
    <div>
      ${(r.intro || []).map(p => `<p>${esc(p)}</p>`).join('')}
      ${podium.length === 3 ? `<div class="podium">${order.map(p => `<div class="step s${p.pos}">${photos(p.rider, `${cls}/${year}`, 'md')}<div class="place">${p.pos}</div><div class="who body-4">${riderLink(p.rider)}</div><div class="sub">${esc(p.team || p.constructor || '')}</div><div class="sub num-font">${esc(p.time || '')}</div></div>`).join('')}</div>` : ''}
      ${classification(r.results, `${esc(name)} ${r.results2 ? 'race 1' : 'race'} classification`, `${cls}/${year}`)}
      ${classification(r.results2, `${esc(name)} race 2 classification`, `${cls}/${year}`)}
      ${classification(r.sprint, `${esc(name)} sprint classification`, `${cls}/${year}`)}
      ${r.raceCancelled ? '<div class="note body-6"><i class="ph ph-info" aria-hidden="true"></i><p>The race was called off on the day (see the summary above).</p></div>' : ''}
      ${!r.results && !r.cancelled && !r.noRace && !r.raceCancelled ? `<div class="note body-6"><i class="ph ph-info" aria-hidden="true"></i><p>${r.page ? `The Wikipedia article for this race does not include the ${esc(name)} results, so only the winner from the season page is shown.` : 'Wikipedia has no separate article for this race, so only the winner from the season page is shown.'}</p></div>` : ''}
      ${sourceLine(r.source)}
    </div>
    <aside class="infobox" aria-label="Race facts"><dl>
      ${r.officialName || info['Official name'] ? `<dt>${icon('seal')}Official name</dt><dd>${esc(info['Official name'] || r.officialName)}</dd>` : ''}
      <dt>${icon('calendar-blank')}Date</dt><dd>${esc(info.Date || r.date || '—')}</dd>
      <dt>${icon('map-pin')}Circuit</dt><dd>${esc(info.Location || r.circuit || '—')}</dd>
      ${info.Course ? `<dt>${icon('path')}Course</dt><dd>${esc(info.Course)}</dd>` : ''}
      ${info.Weather ? `<dt>${icon('cloud-sun')}Weather</dt><dd>${esc(info.Weather)}</dd>` : ''}
      <dt>${icon('timer')}${esc(name)} pole position</dt><dd>${riderLink(r.pole)}</dd>
      <dt>${icon('lightning')}${esc(name)} fastest lap</dt><dd>${riderLink(r.fastestLap)}</dd>
      <dt>${icon('trophy')}${esc(name)} winner${r.winner2 ? 's' : ''}</dt><dd>${riderLink(r.winner)}${r.winner2 ? ` <span class="muted">(race 1)</span><br>${riderLink(r.winner2)} <span class="muted">(race 2)</span>` : ''}${r.team ? `<br><span class="muted">${esc(r.team)}</span>` : ''}</dd>
    </dl></aside>
  </div>
  <nav class="pager title-4" aria-label="Other rounds">
    ${prev ? `<a href="#/race/${year}/${cls}/${prev.round}">${icon('arrow-left')}R${prev.round} ${esc(shortName(prev.name))}</a>` : `<a href="#/season/${year}/${cls}">${icon('arrow-left')}${year} ${esc(name)} season</a>`}
    ${next ? `<a href="#/race/${year}/${cls}/${next.round}">R${next.round} ${esc(shortName(next.name))}${icon('arrow-right')}</a>` : `<a href="#/season/${year}/${cls}">${year} ${esc(name)} season${icon('arrow-right')}</a>`}
  </nav>`;
}

async function championsPage(cls = 'premier') {
  const idx = await getIndex();
  const list = yearsWith(idx, cls);
  const titles = {};
  list.forEach(s => splitNames(s.classes[cls].champion?.rider).forEach(n => { titles[n] = (titles[n] || 0) + 1; }));
  const ranked = Object.entries(titles).sort((a, b) => b[1] - a[1]);
  const max = ranked[0]?.[1] || 1;
  const c = classDef(cls);
  return `
  <header class="page-head">
    <p class="kicker caption-3">${icon('trophy')}${esc(c.names)} · ${list.at(-1)?.year}–${list[0]?.year}</p>
    <h1>World champions</h1>
    <p class="body-3">${ranked.length} ${cls === 'sidecar' ? 'drivers and passengers have' : 'riders have'} won the ${esc(c.short)} title across ${list.length} seasons.</p>
  </header>
  ${classTabs(cls, k => `#/champions/${k}`)}
  <h2>Titles by ${cls === 'sidecar' ? 'driver and passenger' : 'rider'}</h2>
  <div class="bars body-6">${ranked.map(([n, k]) => `<div class="bar"><span>${riderLink(n)}</span><div class="track"><div class="fill" style="transform:scaleX(${k / max})"></div></div><b>${k}</b></div>`).join('')}</div>
  <h2>Champions by season</h2>
  ${table(['Season', 'Class', 'Champion', 'Bike', 'Team', 'Points', 'Constructors'], list.map(s => { const x = s.classes[cls]; return `<tr><td><a class="link" href="#/season/${s.year}/${cls}">${s.year}</a></td><td>${badge(cls, s.year)}</td><td class="who-cell">${photos(x.champion?.rider, `${cls}/${s.year}`)}<b>${riderLink(x.champion?.rider)}</b>${flag(x.champion?.flag)}</td><td>${esc(x.champion?.bike || '')}</td><td>${esc(x.champion?.team || '')}</td><td class="num">${x.champion?.points ?? ''}</td><td>${esc(x.constructorChampion || '')}</td></tr>`; }))}`;
}

// riders.json: [{ n: name, f: flag, c: { <class>: { t: [title years], w: wins, p: podiums, pl: poles, s: starts, y: [years] } } }]
const totals = r => {
  const t = { t: [], w: 0, p: 0, pl: 0, s: 0, y: [] };
  for (const x of Object.values(r.c)) { t.t.push(...x.t); t.w += x.w; t.p += x.p; t.pl += x.pl; t.s += x.s; x.y.forEach(y => !t.y.includes(y) && t.y.push(y)); }
  return t;
};

async function ridersPage(cls = 'all') {
  await getIndex();
  const all = await getRiders();
  const pick = r => (cls === 'all' ? (r._t ??= totals(r)) : r.c[cls]);
  const riders = all.filter(pick).sort((a, b) => pick(b).w - pick(a).w || pick(b).t.length - pick(a).t.length || pick(b).p - pick(a).p || pick(b).s - pick(a).s);
  const limit = 500;
  const row = r => { const x = pick(r); return `<tr data-name="${esc(r.n.toLowerCase())}"><td class="who-cell">${photo(r.n, 'profile')}${riderLink(r.n)}${flag(r.f)}</td><td>${CLASSES.filter(c => r.c[c.key]).map(c => badge(c.key)).join(' ')}</td><td class="num">${x.t.length || ''}</td><td class="num">${x.w || ''}</td><td class="num">${x.p || ''}</td><td class="num">${x.pl || ''}</td><td class="num">${x.s || ''}</td><td>${seasonRange(x.y)}</td></tr>`; };
  setTimeout(() => {
    const f = document.getElementById('rider-filter');
    const body = document.querySelector('#riders-table tbody');
    const note = document.getElementById('rider-note');
    f?.addEventListener('input', () => {
      const q = f.value.trim().toLowerCase();
      const hits = q ? riders.filter(r => nameKey(r.n).includes(nameKey(q))) : riders;
      body.innerHTML = hits.length ? hits.slice(0, limit).map(row).join('')
        : `<tr><td class="empty-cell" colspan="8">No rider named “${esc(f.value.trim())}”${cls === 'all' ? '' : ` in the ${esc(classDef(cls).short)} class`}. Check the spelling or try the surname only.</td></tr>`;
      note.textContent = hits.length > limit ? `Showing the first ${limit} of ${hits.length.toLocaleString()} riders. Type more of the name to narrow it down.` : `${hits.length.toLocaleString()} riders`;
    });
  });
  return `
  <header class="page-head">
    <p class="kicker caption-3">${icon('users-three')}${cls === 'all' ? 'All classes' : esc(classDef(cls).names)}</p>
    <h1>Riders</h1>
    <p class="body-3">${riders.length.toLocaleString()} riders, ranked by race wins. Starts and podiums count only races whose classification is on Wikipedia, so they are incomplete for the early decades.</p>
  </header>
  ${classTabs(cls, k => `#/riders/${k}`, undefined, undefined, `<a class="pill button-sm ${cls === 'all' ? 'active' : ''}" href="#/riders/all">All classes</a>`)}
  <div class="filter-row">
    <label class="field">${icon('magnifying-glass')}<input id="rider-filter" type="search" placeholder="Filter riders by name" aria-label="Filter riders by name"></label>
    <p id="rider-note" class="body-6">${riders.length > limit ? `Showing the top ${limit} of ${riders.length.toLocaleString()}` : `${riders.length.toLocaleString()} riders`}</p>
  </div>
  <div id="riders-table">${table(['Rider', 'Classes', 'Titles', 'Wins', 'Podiums', 'Poles', 'Starts', 'Seasons'], riders.slice(0, limit).map(row))}</div>`;
}

async function riderPage(name) {
  await getIndex();
  const r = (await getRiders()).find(x => nameKey(x.n) === nameKey(name));
  if (!r) return notFound();
  name = r.n;
  const t = totals(r);
  const seasonRows = [], raceWins = [];
  for (const c of CLASSES) {
    const x = r.c[c.key];
    if (!x) continue;
    for (const y of x.y) {
      const s = await getSeason(c.key, y);
      const st = s.standings.find(z => hasRider(z.rider, name));
      let wins = 0;
      for (const race of s.races) {
        if (race.noRace || race.cancelled) continue;
        if (hasRider(race.winner, name)) { wins++; raceWins.push({ y, cls: c.key, round: race.round, name: race.name }); }
        if (hasRider(race.winner2, name)) { wins++; raceWins.push({ y, cls: c.key, round: race.round, name: race.name + ' (race 2)' }); }
      }
      const champ = !s.standings.length && s.champion && hasRider(s.champion.rider, name);
      seasonRows.push({ y, html: `<tr class="${placeClass(st?.pos || (champ ? '1' : ''))}"><td class="who-cell">${photo(name, `${c.key}/${y}`)}<a class="link" href="#/season/${y}/${c.key}/standings">${y}</a></td><td>${badge(c.key, y)}</td><td class="pos">${esc(st?.pos || (champ ? '1' : '—'))}</td><td>${esc(st?.bike || (champ ? s.champion.bike : '') || '')}</td><td>${esc(st?.team || '')}</td><td class="num">${wins || ''}</td><td class="num">${st?.points ?? ''}</td></tr>` });
    }
  }
  seasonRows.sort((a, b) => a.y - b.y);
  const titleList = CLASSES.flatMap(c => (r.c[c.key]?.t || []).map(y => `${y} ${classLabel(c.key, y)}`)).sort();
  return `
  ${crumbs([['Riders', '#/riders'], [name]])}
  <section class="hero">
    <div class="hero-copy">
      <p class="kicker caption-3">${icon('user')}${r.f ? esc(r.f) + ' · ' : ''}${esc(seasonRange(t.y))}</p>
      <h1>${esc(name)}</h1>
      <p class="body-3">${CLASSES.filter(c => r.c[c.key]).map(c => esc(c.short)).join(', ')}${titleList.length ? ` · World champion: ${esc(titleList.join(', '))}` : ''}</p>
      <div class="stats">
        <div class="stat"><b class="heading-6 num-font">${t.t.length}</b><span>World titles</span></div>
        <div class="stat"><b class="heading-6 num-font">${t.w}</b><span>Race wins</span></div>
        <div class="stat"><b class="heading-6 num-font">${t.p}</b><span>Podiums</span></div>
        <div class="stat"><b class="heading-6 num-font">${t.pl}</b><span>Poles</span></div>
        <div class="stat"><b class="heading-6 num-font">${t.s}</b><span>Classified starts</span></div>
      </div>
    </div>
    ${photo(name, 'profile', 'xl') ? `<div class="hero-photos">${photo(name, 'profile', 'xl')}</div>` : ''}
  </section>
  <h2>By class</h2>
  ${table(['Class', 'Titles', 'Wins', 'Podiums', 'Poles', 'Starts', 'Seasons'], CLASSES.filter(c => r.c[c.key]).map(c => { const x = r.c[c.key]; return `<tr><td>${esc(c.short)} <span class="muted">(${esc(c.names)})</span></td><td class="num">${x.t.length || ''}</td><td class="num">${x.w || ''}</td><td class="num">${x.p || ''}</td><td class="num">${x.pl || ''}</td><td class="num">${x.s || ''}</td><td>${seasonRange(x.y)}</td></tr>`; }))}
  <h2>Season by season</h2>
  ${table(['Season', 'Class', 'Pos', 'Bike', 'Team', 'Wins', 'Points'], seasonRows.map(x => x.html))}
  ${raceWins.length ? `<h2>Race wins</h2>${table(['Season', 'Class', 'Round', 'Grand Prix'], raceWins.sort((a, b) => a.y - b.y || a.round - b.round).map(w => `<tr><td>${w.y}</td><td>${badge(w.cls, w.y)}</td><td>${w.round}</td><td><a class="link" href="#/race/${w.y}/${w.cls}/${w.round}">${esc(shortName(w.name))}</a></td></tr>`))}` : ''}
  <p class="source body-6">${icon('book-open-text')}<a href="https://en.wikipedia.org/wiki/${slug(name.replace(/ /g, '_'))}" target="_blank" rel="noopener">${esc(name)} on Wikipedia</a></p>`;
}

function seasonRange(list) {
  const ys = [...list].sort((a, b) => a - b); const out = [];
  for (let i = 0; i < ys.length; i++) { let j = i; while (ys[j + 1] === ys[j] + 1) j++; out.push(i === j ? ys[i] : `${ys[i]}–${ys[j]}`); i = j; }
  return out.join(', ');
}
const notFound = () => `
  <section class="empty">
    ${icon('road-horizon')}
    <h1 class="heading-4 grad">This page is off the track</h1>
    <p>The link may be mistyped, or the season, race or rider is not in the archive. Pick up again from one of these.</p>
    <div class="actions">
      <a class="btn btn-primary button-md" href="#/">${icon('calendar-blank')}All seasons</a>
      <a class="btn btn-ghost button-md" href="#/riders">${icon('users-three')}Riders</a>
    </div>
  </section>`;

function aboutPage(section) {
  setTimeout(() => section && document.getElementById(section)?.scrollIntoView());
  return `
  <header class="page-head">
    <p class="kicker caption-3">${icon('info')}About</p>
    <h1>About this archive</h1>
    <p class="body-3">A free, unofficial reference to Grand Prix motorcycle racing since 1949, built from Wikipedia.</p>
  </header>
  <article class="prose">
    <h2>What is here</h2>
    <p>Every season of the World Championship classes that raced at the Grands Prix: the premier class (500cc, then MotoGP), 350cc, 250cc and Moto2, 125cc and Moto3, 50cc and 80cc, sidecars and MotoE. For each season you get the calendar, race winners, standings, constructors and entry lists, and for each race the classification where Wikipedia has it.</p>
    <p>Where Wikipedia leaves something out, the page says so instead of guessing. Many race articles before 1993 list only the top class, so the other classes show the winner without a full classification.</p>
    <h2>Sources and licences</h2>
    <ul>
      <li>Text and results come from <a href="https://en.wikipedia.org/" target="_blank" rel="noopener">English Wikipedia</a> under the <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener">CC BY-SA 4.0</a> licence. Every season and race page links to the article it was built from.</li>
      <li>Rider photos come from <a href="https://commons.wikimedia.org/" target="_blank" rel="noopener">Wikimedia Commons</a>. Each page lists the author and licence of every photo it shows under Photo credits.</li>
      <li>This site is not affiliated with MotoGP™, Dorna Sports or the FIM.</li>
    </ul>
    <h2 id="privacy">Privacy</h2>
    <p>This site sets no cookies, has no accounts and runs no analytics or tracking. Your searches stay in your browser.</p>
    <p>Fonts load from Google Fonts, icons from unpkg and photos from Wikimedia’s servers. As with any web request, those services receive your IP address and browser details under their own privacy policies.</p>
    <h2 id="terms">Terms of use</h2>
    <p>You may reuse the data on this site under the same CC BY-SA 4.0 licence as its Wikipedia source, crediting Wikipedia. Photos keep the licence shown in their credit. The archive is provided as is, and results can contain errors carried over from the source articles.</p>
  </article>`;
}

// ------------------------------------------------------------ search
// search.json rows: [label, href, sub, extra]
let searchItems = null;
async function buildSearch() {
  if (searchItems) return searchItems;
  const [riders, rows] = await Promise.all([getRiders(), getSearch()]);
  searchItems = [
    ...riders.map(r => { const t = totals(r); return { label: r.n, sub: `${t.w} wins · ${t.t.length} titles`, href: `#/rider/${slug(r.n)}`, rank: t.w + t.t.length * 5 }; }).sort((a, b) => b.rank - a.rank),
    ...rows.map(([label, href, sub, extra]) => ({ label, href, sub, extra })),
  ];
  return searchItems;
}
const input = document.getElementById('search');
const box = document.getElementById('search-results');
const searchEl = document.querySelector('.search');
input.addEventListener('input', async () => {
  const q = input.value.trim();
  if (q.length < 2) { box.hidden = true; return; }
  const terms = q.toLowerCase().split(/\s+/).map(nameKey).filter(Boolean);
  try {
    const items = (await buildSearch()).filter(i => { const t = nameKey(i.label + ' ' + (i.extra || '')); return terms.every(x => t.includes(x)); }).slice(0, 15);
    box.innerHTML = items.length
      ? items.map(i => `<a href="${i.href}"><span>${esc(i.label)}</span><small class="caption-5">${esc(i.sub)}</small></a>`).join('')
      : `<div class="empty-inline">No matches for “${esc(q)}”. Try a surname, a year or a Grand Prix, like “Hailwood” or “1977 Dutch”.</div>`;
  } catch {
    box.innerHTML = '<div class="empty-inline">Search could not load its index. Check your connection and try again.</div>';
  }
  box.hidden = false;
});
input.addEventListener('keydown', e => {
  if (e.key === 'Enter') { const a = box.querySelector('a[href]'); if (a) location.hash = a.getAttribute('href'); }
  if (e.key === 'ArrowDown') { e.preventDefault(); box.querySelector('a[href]')?.focus(); }
  if (e.key === 'Escape') box.hidden = true;
});
box.addEventListener('keydown', e => {
  const links = [...box.querySelectorAll('a[href]')], i = links.indexOf(document.activeElement);
  if (e.key === 'ArrowDown') { e.preventDefault(); links[Math.min(i + 1, links.length - 1)]?.focus(); }
  if (e.key === 'ArrowUp') { e.preventDefault(); (i > 0 ? links[i - 1] : input).focus(); }
  if (e.key === 'Escape') { box.hidden = true; input.focus(); }
});
document.addEventListener('click', e => { if (!e.target.closest('.search')) box.hidden = true; });

// ------------------------------------------------------------ mobile menu
const menu = document.getElementById('mobile-menu');
const toggle = document.querySelector('.menu-toggle');
const navEl = document.querySelector('.nav');
function setMenu(open) {
  toggle.setAttribute('aria-expanded', String(open));
  toggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  menu.classList.toggle('open', open);
  document.body.style.overflow = open ? 'hidden' : '';
  // the one search box lives in the bar on wide screens and in the menu on small ones
  if (open) menu.querySelector('.search-slot').appendChild(searchEl);
  else if (searchEl.parentElement !== navEl) navEl.insertBefore(searchEl, toggle);
}
toggle.addEventListener('click', () => setMenu(toggle.getAttribute('aria-expanded') !== 'true'));
document.addEventListener('keydown', e => { if (e.key === 'Escape' && menu.classList.contains('open')) { setMenu(false); toggle.focus(); } });
matchMedia('(min-width: 761px)').addEventListener('change', e => { if (e.matches) setMenu(false); });

// ------------------------------------------------------------ motion
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
// sections rise and fade in once as they enter the viewport
const revealer = new IntersectionObserver(entries => {
  for (const e of entries) if (e.isIntersecting) { e.target.classList.add('in'); revealer.unobserve(e.target); }
}, { rootMargin: '0px 0px -8% 0px' });
function setupReveals() {
  if (reduceMotion.matches) return;
  app.querySelectorAll(':scope > section, :scope > .table-wrap, :scope > .bars, :scope > .grid, .section .card, .layout, .podium, :scope > h2, .tagline').forEach(el => {
    if (el.getBoundingClientRect().top < innerHeight) return; // already on screen: no entrance needed
    el.classList.add('reveal'); revealer.observe(el);
  });
}
// tagline: each word lights up as it crosses a line 60% down the viewport (scroll handled once per frame)
let taglineWords = [], ticking = false;
function updateTagline() {
  ticking = false;
  const line = innerHeight * 0.6;
  for (const w of taglineWords) w.classList.toggle('on', w.getBoundingClientRect().top < line);
}
addEventListener('scroll', () => { if (taglineWords.length && !ticking) { ticking = true; requestAnimationFrame(updateTagline); } }, { passive: true });
function setupTagline() {
  taglineWords = [...app.querySelectorAll('.tagline .w')];
  if (reduceMotion.matches) { taglineWords.forEach(w => w.classList.add('on')); taglineWords = []; return; }
  updateTagline();
}

// ------------------------------------------------------------ router
const skeleton = page => `<div class="skeleton" aria-busy="true" aria-label="Loading">${page === 'home'
  ? '<div class="sk sk-hero"></div><div class="sk sk-pills"></div><div class="sk-grid">' + '<div class="sk sk-card"></div>'.repeat(8) + '</div>'
  : '<div class="sk sk-pills"></div><div class="sk sk-hero"></div>' + '<div class="sk sk-row"></div>'.repeat(8)}</div>`;

async function route() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  box.hidden = true; input.value = '';
  setMenu(false);
  const section = ['season', 'race', 'era', ''].includes(parts[0]) ? '' : parts[0] === 'rider' ? 'riders' : parts[0];
  document.querySelectorAll('.nav-links a, .mobile-menu > a').forEach(a => {
    const on = a.getAttribute('href') === '#/' + section;
    a.classList.toggle('active', on);
    on ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current');
  });
  app.innerHTML = skeleton(['', 'era'].includes(parts[0]) ? 'home' : 'page');
  try {
    // the class list every route depends on, and the photo index
    await Promise.all([getIndex(), getImages()]);
    usedPhotos.clear();
    let html;
    switch (parts[0]) {
      case '': html = await homePage(); break;
      case 'era': html = await homePage(parts[1]); break;
      case 'season': // #/season/<year>[/<class>][/<tab>]  (older links: #/season/<year>/<tab>)
        html = isClass(parts[2]) ? await seasonPage(parts[1], parts[2], parts[3]) : await seasonPage(parts[1], 'premier', parts[2]);
        break;
      case 'race': // #/race/<year>/<class>/<round>  (older links: #/race/<year>/<round>)
        html = isClass(parts[2]) ? await racePage(parts[1], parts[2], parts[3]) : await racePage(parts[1], 'premier', parts[2]);
        break;
      case 'champions': html = await championsPage(isClass(parts[1]) ? parts[1] : 'premier'); break;
      case 'riders': html = await ridersPage(isClass(parts[1]) ? parts[1] : 'all'); break;
      case 'rider': html = await riderPage(parts[1]); break;
      case 'about': html = aboutPage(parts[1]); break;
      default: html = notFound();
    }
    app.innerHTML = html + photoCredits();
    const title = app.querySelector('h1')?.textContent.trim();
    document.title = title ? `${title} · MotoGP Wiki` : 'MotoGP Wiki';
    // tab and era switches stay in place; anything else starts at the top
    const samePage = route.last && route.last[0] === parts[0] && route.last[1] === parts[1] && ['season', 'era', ''].includes(parts[0]);
    if (!samePage) window.scrollTo(0, 0);
    route.last = parts;
    setupReveals();
    setupTagline();
  } catch (e) {
    app.innerHTML = `
    <section class="empty">
      ${icon('warning-circle')}
      <h1 class="heading-4 grad">This page could not load</h1>
      <p>${esc(e.message)}. If you are running the site yourself, run <code>npm run scrape</code> to build the data, then reload.</p>
      <div class="actions"><a class="btn btn-primary button-md" href="#/">${icon('calendar-blank')}All seasons</a></div>
    </section>`;
  }
}
window.addEventListener('hashchange', route);
route();
