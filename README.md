# MotoGP Wiki

A static wiki of Grand Prix motorcycle racing since 1949, covering every World Championship class that raced at the Grands Prix: premier (500cc → MotoGP), 350cc (1949–1982), intermediate (250cc → Moto2), lightweight (125cc → Moto3), 50cc/80cc (1962–1989), sidecars (1949–1996) and MotoE (2019–). Data is scraped from English Wikipedia.

## Run it

```
npm install          # once (installs cheerio, used by the scraper)
npm run scrape       # fetch & parse Wikipedia → site/data/  (1949–2026 by default)
npm start            # serve the site at http://localhost:8080
```

Scrape other years: `node scraper/scrape.mjs 2010 2015` (or a single year: `node scraper/scrape.mjs 2024`).
Only one class: add `--class=<key>` with one of `premier`, `350cc`, `intermediate`, `lightweight`, `50cc-80cc`, `sidecar`, `motoe`.
Downloaded pages are cached in `cache/`; add `--refresh` to re-download them.
Rebuild only the rider and search summaries: `node scraper/scrape.mjs --summaries`.

## How it works

- **`scraper/scrape.mjs`** uses the MediaWiki parse API. For each year and class it reads the class's own season article
  where one exists (`YYYY MotoGP World Championship`, `YYYY Moto2 World Championship`, `YYYY Moto3 World Championship`),
  otherwise the combined `YYYY Grand Prix motorcycle racing season` article and that class's sections of it. It extracts
  calendar, results, riders' standings with per-round results, constructors' standings, entry list and summary,
  then follows each round's *Report* link to the race article for the infobox, intro, the class's race classification
  (and the MotoGP sprint) and the class's pole and fastest lap.
- **`site/`** is a dependency-free single-page app (`index.html`, `app.js`, `styles.css`) that reads
  `site/data/index.json` (years, classes), `site/data/<class>/YYYY.json` (one season of one class), and the summaries
  `site/data/riders.json` and `site/data/search.json`, which the scraper builds so the Riders page and search load one small file
  instead of every season.
  Pages: all seasons, season (per class, 5 tabs), race (with links to the same meeting in the other classes), champions and riders (per class), rider profile across classes, and global search.
- **`server.mjs`** is a tiny static file server. The `site/` folder can also be deployed to any static host.

## Rider photos

`node scraper/images.mjs` (run after the scrape; about an hour the first time, its downloads are cached in `cache/img/`)
finds photos on Wikimedia Commons and writes `site/data/images.json`:

- each rider's Commons category comes from Wikidata, through the rider's Wikipedia article;
- on season, race and champions pages a rider is shown with a photo from that season, choosing one that names
  the factory he rode for that year (Honda, Yamaha, MV Agusta, ...) and is within four years, or else a photo from
  the same year that shows no other factory;
- the rider page shows the latest photo of the rider.

Commons rate-limits the photo lookups, so a full run takes hours. It can be stopped at any time: everything it
downloaded is cached, and `node scraper/images.mjs --cached` builds `images.json` from what is there (plus each rider's
Wikipedia article photo) in a minute. Run it again without `--cached` later to fetch the rest.

Photos are not copied: the site loads Wikimedia's thumbnails. Every page lists the author and licence of the photos it
shows (Photo credits, at the bottom), as their licences require.

## Known gaps in the source

- Many race articles before 1993, and the 2024–2026 ones, list only the top class: other classes show the winner only.
- Sidecars: race winners are listed for 1949–1972 only; later seasons show the champion crew from the champions list.
- Some early standings tables are incomplete (e.g. 1991 250cc stops after 9 rounds).

## Licence of the data

Text and data come from Wikipedia and are available under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
Every season and race page links to its source article. If you publish the site, keep that attribution.
