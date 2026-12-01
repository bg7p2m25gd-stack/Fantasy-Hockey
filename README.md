# NFHL Front Office

A static tool for a 24-team, weekly head-to-head categories fantasy hockey league.

Built so far: the daily NHL data job, category rankings with value per dollar, and a CBJ cap view.
A weekly matchup planner is also built but not linked from the site.
Planned: trade analyzer, waiver finder.

## Publish it (one time)

1. Commit and push these files to `main` with your Git app.
2. On GitHub: **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. **Actions → Update data and publish → Run workflow** (a push also starts it).

If the first run fails at the Pages step, it ran before step 2. Run it again.

The job then runs daily at 11:00 UTC. It builds the data during the run and publishes it without
committing anything, so your local copy never falls behind. If a pull fails, the last good site stays up.

GitHub turns off scheduled workflows in a public repo after 60 days with no commits. If the "updated"
date on the page goes stale, re-enable the workflow on the Actions tab.

## Rosters and cap hits

The rankings page reads one committed file, `site/data/fantrax/players.csv`. To update it:

1. In Fantrax, export the full player list (all players, not only free agents) as CSV.
2. Replace `site/data/fantrax/players.csv` with it, keeping that name.
3. Commit and push. The site republishes itself.

The file needs `Player`, `Position` and `Salary` columns; `Team`, `Status` (the franchise that has the
player) and `Contract` are used when present. It is **public** once committed.

The CBJ cap page reads `site/data/fantrax/cbj-roster.csv`, the Fantrax team roster export (it shows
each player's slot). Replace it the same way. After a trade that moves cap space, also change
`TRADED_CAP` in `site/capdata.js`.

CSV files in the repo's top folder are ignored by Git.

## Trade values, trade tool and roster advice

**Trades** ranks trade partners by category fit, and judges and suggests trades. **Roster advice** lists players who would help and players to move.

Values come from `site/data/fantrax/asset-model.json`: weights fitted to the league's own trades. Only the
weights are published, not the trade history. To refit (on a Mac, with numpy), put the newest
`...Transaction-History-Trade....csv` export in the top folder and run:

```bash
python3 scripts/fit_values.py
```

It describes players from `site/data/`, so run `scripts/fetch_data.py` first for current stats. The script
prints how well the weights predict trades they were not fitted on. With about 130 trades that is rough:
half come within about 37%.

`site/data/fantrax/cbj-picks.json` lists the future picks CBJ holds. Edit it after trading a pick.

## Run it on your computer

```bash
python3 scripts/fetch_data.py
```

```bash
python3 -m http.server 8000 --directory site
```

Open http://localhost:8000.

## Keys

The repo is public. Never commit keys or cookies. The Natural Stat Trick key lives in the GitHub Actions
secret `NST_KEY` (**Settings → Secrets and variables → Actions**) and is used only by the daily job, never
by the page. Each run makes up to six page requests. If Natural Stat Trick fails, the site still publishes
without its columns, and the run page shows a warning. A run on your computer skips it.

## Layout

| Path | What it does |
| --- | --- |
| `scripts/fetch_data.py` | Pulls stats (this season and last) and the schedule into `site/data/` |
| `scripts/nst.py` | Adds Natural Stat Trick numbers when the key is set |
| `.github/workflows/daily.yml` | Runs the pull and publishes `site/` |
| `site/value.js` | Category scoring, replacement level |
| `site/fantrax.js` | Reads Fantrax CSVs and matches names |
| `site/app.js` | The rankings page |
| `site/capdata.js`, `site/cap.js` | The CBJ cap page |
| `scripts/fit_values.py` | Fits trade values to the trade history |
| `site/assets.js`, `site/team.js`, `site/deals.js` | Asset values, weekly category strength, trade and roster logic |
| `site/trade.js`, `site/advice.js`, `site/context.js` | The trade and advice pages |
| `site/matchup.js` | Lineup filling, weekly projection, win chances |
| `site/planner.js` | The matchup planner page (not linked) |
| `site/data.js` | Loading shared by the pages |
| `site/data/fantrax/players.csv` | Rosters and cap hits |
| `site/data/fantrax/cbj-roster.csv` | CBJ slots and cap hits |
