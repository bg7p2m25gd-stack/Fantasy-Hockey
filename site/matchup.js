// Weekly matchup projection. No DOM code in here.
import { SKATER_CATS, GOALIE_CATS } from "./value.js";

export const SLOTS = { C: 4, W: 8, D: 6 };
export const GOALIE_SLOTS = 2;
export const MIN_SKATER_GP = 35;

const PRIOR_GAMES = 15; // how many games of last season are mixed into this season's rate
const SKATER_KEYS = SKATER_CATS.map(c => c.key);
const GOALIE_KEYS = ["w", "sv", "sa", "ga", "toi", "so"];

// Per-game (skaters) or per-start (goalies) rates, steadied with last season.
export function rates(now, before, goalie) {
  const keys = goalie ? GOALIE_KEYS : SKATER_KEYS;
  const games = p => (p ? (goalie ? p.gs : p.gp) : 0);
  const n = games(now), m = games(before);
  if (!n && !m) return null;
  const weight = Math.min(PRIOR_GAMES, m);
  return Object.fromEntries(keys.map(k => [k,
    ((n ? now[k] : 0) + (m ? (before[k] / m) * weight : 0)) / (n + weight)]));
}

// Fill C/W/D slots with the best group. Taking players best-first and shuffling
// multi-position players to make room gives the highest total value.
export function fillSlots(players, slots = SLOTS) {
  const filled = Object.fromEntries(Object.keys(slots).map(k => [k, []]));
  const place = (p, seen) => {
    for (const pos of p.eligible) {
      if (!(pos in filled) || seen.has(pos)) continue;
      seen.add(pos);
      if (filled[pos].length < slots[pos]) { filled[pos].push(p); return true; }
      for (let i = 0; i < filled[pos].length; i++) {
        if (place(filled[pos][i], seen)) { filled[pos][i] = p; return true; }
      }
    }
    return false;
  };
  [...players].sort((a, b) => b.value - a.value).forEach(p => place(p, new Set()));
  return Object.values(filled).flat();
}

// roster: [{ id, team, pos, eligible, value, share, rate }]
// share = chance of playing (skater) or starting (goalie) when the NHL team plays.
export function project(roster, games, dates) {
  const playing = date => new Set(games.filter(g => g.date === date && g.status === "OK")
    .flatMap(g => [g.home, g.away]));
  const skaters = Object.fromEntries(SKATER_KEYS.map(k => [k, 0]));
  const goalies = Object.fromEntries(GOALIE_KEYS.map(k => [k, 0]));
  const byPlayer = new Map(roster.map(p => [p.id, { games: 0, used: 0, expected: 0 }]));
  const days = [];
  let skaterGames = 0, starts = 0, noStart = 1;

  for (const date of dates) {
    const teams = playing(date);
    const here = roster.filter(p => teams.has(p.team));
    here.forEach(p => byPlayer.get(p.id).games++);
    const ready = here.filter(p => p.share > 0 && p.rate);

    const lineup = fillSlots(ready.filter(p => p.pos !== "G"));
    for (const p of lineup) {
      for (const k of SKATER_KEYS) skaters[k] += p.rate[k] * p.share;
      skaterGames += p.share;
      byPlayer.get(p.id).used++;
      byPlayer.get(p.id).expected += p.share;
    }

    const inNet = ready.filter(p => p.pos === "G")
      .sort((a, b) => b.share - a.share || b.value - a.value)
      .slice(0, GOALIE_SLOTS);
    for (const p of inNet) {
      for (const k of GOALIE_KEYS) goalies[k] += p.rate[k] * p.share;
      starts += p.share;
      noStart *= 1 - p.share;
      byPlayer.get(p.id).used++;
      byPlayer.get(p.id).expected += p.share;
    }
    days.push({ date, skaters: lineup.length, goalies: inNet.length,
      benched: ready.filter(p => p.pos !== "G").length - lineup.length });
  }
  return { skaters, goalies, skaterGames, starts, noStart, byPlayer, days };
}

// ---- Odds ----

function normalCDF(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const tail = Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI) *
    t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x >= 0 ? 1 - tail : tail;
}

function poisson(mean) {
  const size = Math.ceil(mean + 8 * Math.sqrt(mean) + 10);
  const out = [];
  let log = -mean;
  for (let k = 0; k < size; k++) {
    out.push(Math.exp(log));
    log += Math.log(mean || 1e-12) - Math.log(k + 1);
  }
  return out;
}

// Chance that count A beats count B, and that they tie.
function countOdds(a, b) {
  const pa = poisson(a), pb = poisson(b);
  let win = 0, tie = 0, below = 0;
  for (let k = 0; k < pa.length; k++) {
    win += pa[k] * below;
    tie += pa[k] * (pb[k] ?? 0);
    below += pb[k] ?? 0;
  }
  return { win, tie };
}

const normalOdds = (diff, variance) => ({
  win: variance > 0 ? normalCDF(diff / Math.sqrt(variance)) : diff > 0 ? 1 : diff < 0 ? 0 : 0.5,
  tie: 0,
});

export const gaa = g => (g.toi ? (g.ga * 3600) / g.toi : null);
export const svp = g => (g.sa ? g.sv / g.sa : null);

// Category by category, from team A's side. Ties count half.
export function compare(a, b) {
  const rows = SKATER_CATS.map(c => {
    const x = a.skaters[c.key], y = b.skaters[c.key];
    // PIM arrives in lumps, so it swings more than a simple count.
    const odds = c.key === "pim" ? normalOdds(x - y, c.noise(x) + c.noise(y)) : countOdds(x, y);
    return { ...c, group: "skater", a: x, b: y, ...odds };
  });

  for (const c of GOALIE_CATS) {
    const x = a.goalies, y = b.goalies;
    let va, vb, odds;
    if (c.key === "gaa" || c.key === "svp") {
      va = c.key === "gaa" ? gaa(x) : svp(x);
      vb = c.key === "gaa" ? gaa(y) : svp(y);
      if (va === null || vb === null) {
        odds = { win: va !== null ? 1 : 0, tie: va === null && vb === null ? 1 : 0 };
      } else if (c.key === "gaa") {
        const spread = g => g.ga / (g.toi / 3600) ** 2;
        odds = normalOdds(vb - va, spread(x) + spread(y)); // lower wins
      } else {
        const p = (x.sv + y.sv) / (x.sa + y.sa);
        odds = normalOdds(va - vb, p * (1 - p) * (1 / x.sa + 1 / y.sa));
      }
    } else {
      va = x[c.key];
      vb = y[c.key];
      // Saves depend on who starts, so they swing about 50 per start.
      odds = c.key === "sv"
        ? normalOdds(va - vb, 50 * (a.starts + b.starts) + va + vb)
        : countOdds(va, vb);
    }
    rows.push({ ...c, group: "goalie", a: va, b: vb, ...odds });
  }

  const points = rows.reduce((s, r) => s + r.weight * (r.win + r.tie / 2), 0);
  const total = rows.reduce((s, r) => s + r.weight, 0);
  return { rows, points, total };
}

// Monday-to-Sunday weeks that contain games.
export function weeks(games) {
  const iso = d => d.toISOString().slice(0, 10);
  const seen = new Map();
  for (const g of games) {
    const day = new Date(`${g.date}T00:00:00Z`);
    day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
    const monday = iso(day);
    if (!seen.has(monday)) {
      seen.set(monday, Array.from({ length: 7 }, (_, i) => {
        const d = new Date(day);
        d.setUTCDate(d.getUTCDate() + i);
        return iso(d);
      }));
    }
  }
  return [...seen.values()].sort((x, y) => x[0].localeCompare(y[0]));
}
