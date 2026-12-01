// What a roster does in a typical week, and what a change to it is worth. No page code here.
import { SKATER_CATS, GOALIE_CATS } from "./value.js";
import { fillSlots, GOALIE_SLOTS } from "./matchup.js";

const TEAM_GAMES = 3.3; // NHL games per team in a week

// Expected weekly production of one player, or null if they have not played this season.
export function weekly(p) {
  if (!p.rate || !p.share) return null;
  const games = TEAM_GAMES * p.share;
  return Object.fromEntries(Object.entries(p.rate).map(([k, v]) => [k, v * games]));
}

// A single number to decide who starts. Skater categories are put on a common scale
// using how much they differ across the league.
export function prepare(players) {
  const skaters = players.filter(p => p.owner && p.pos !== "G").map(weekly).filter(Boolean);
  const spread = {};
  for (const c of SKATER_CATS) {
    const xs = skaters.map(w => w[c.key]);
    const mean = xs.reduce((s, x) => s + x, 0) / (xs.length || 1);
    spread[c.key] = Math.sqrt(xs.reduce((s, x) => s + (x - mean) ** 2, 0) / (xs.length || 1)) || 1;
  }
  for (const p of players) {
    p.wk = weekly(p);
    p.start = !p.wk ? 0 : p.pos === "G"
      ? p.wk.w + 2 * p.wk.so + (p.wk.sv - 0.9 * p.wk.sa) / 4 + p.wk.sv / 60
      : SKATER_CATS.reduce((s, c) => s + (c.weight * p.wk[c.key]) / spread[c.key], 0);
  }
}

export function lineup(roster) {
  const able = roster.filter(p => p.wk);
  const skaters = fillSlots(able.filter(p => p.pos !== "G")
    .map(p => ({ p, eligible: p.positions.filter(x => x !== "G"), value: p.start }))).map(x => x.p);
  const goalies = able.filter(p => p.pos === "G").sort((a, b) => b.start - a.start).slice(0, GOALIE_SLOTS);
  return [...skaters, ...goalies];
}

export function totals(roster) {
  const t = Object.fromEntries([...SKATER_CATS.map(c => c.key), "w", "sv", "sa", "ga", "toi", "so"].map(k => [k, 0]));
  for (const p of lineup(roster)) for (const [k, v] of Object.entries(p.wk)) t[k] += v;
  return t;
}

function normal(z) {
  const k = 1 / (1 + 0.2316419 * Math.abs(z));
  const tail = 0.3989423 * Math.exp(-z * z / 2) *
    k * (0.3193815 + k * (-0.3565638 + k * (1.781478 + k * (-1.821256 + k * 1.330274))));
  return z > 0 ? 1 - tail : tail;
}

// Chance team a beats team b in one category over a week.
function chance(key, a, b) {
  let diff, variance;
  if (key === "gaa" || key === "svp") {
    const startsA = a.toi / 3600, startsB = b.toi / 3600;
    if (!startsA || !startsB) return !startsA && !startsB ? 0.5 : startsA ? 1 : 0;
    if (key === "gaa") {
      diff = b.ga / startsB - a.ga / startsA;
      variance = 2.7 / startsA + 2.7 / startsB;
    } else {
      const pa = a.sv / a.sa, pb = b.sv / b.sa;
      diff = pa - pb;
      variance = (pa * (1 - pa)) / a.sa + (pb * (1 - pb)) / b.sa;
    }
  } else {
    diff = a[key] - b[key];
    const spread = key === "pim" ? 3 : key === "sv" ? 0 : key === "w" ? 0.5 : 1;
    variance = key === "sv" ? 50 * (a.toi + b.toi) / 3600 : spread * (a[key] + b[key]);
  }
  return normal(diff / Math.sqrt(Math.max(variance, key === "svp" ? 1e-6 : 0.25)));
}

export const CATS = [...SKATER_CATS, ...GOALIE_CATS];

// Average chance of winning each category against the other teams, and the expected
// category points per week (18 are on offer, hat tricks and shutouts count double).
export function strength(mine, others) {
  const byCat = {};
  let points = 0;
  for (const c of CATS) {
    byCat[c.key] = others.reduce((s, o) => s + chance(c.key, mine, o), 0) / (others.length || 1);
    points += c.weight * byCat[c.key];
  }
  return { points, byCat };
}

// Everything needed to ask "what if" about any team in the league.
export function league(players) {
  prepare(players);
  const rosters = {};
  for (const p of players) if (p.owner) (rosters[p.owner] ??= []).push(p);
  const base = Object.fromEntries(Object.entries(rosters).map(([code, r]) => [code, totals(r)]));
  const evaluate = (code, roster = rosters[code]) =>
    strength(totals(roster), Object.keys(base).filter(c => c !== code).map(c => base[c]));
  // Strength after giving up some players and receiving others.
  const after = (code, out = [], into = []) => {
    const gone = new Set(out);
    return evaluate(code, [...rosters[code].filter(p => !gone.has(p)), ...into]);
  };
  const rank = (code, key) => {
    const better = (a, b) => (key === "gaa" ? a.ga / (a.toi || 1) < b.ga / (b.toi || 1)
      : key === "svp" ? a.sv / (a.sa || 1) > b.sv / (b.sa || 1) : a[key] > b[key]);
    return 1 + Object.keys(base).filter(c => c !== code && better(base[c], base[code])).length;
  };
  return { rosters, base, evaluate, after, rank };
}

// The categories that moved most between two strengths, weighted by what they are worth.
export function movers(before, now) {
  return CATS.map(c => ({ label: c.label, change: now.byCat[c.key] - before.byCat[c.key], weight: c.weight }))
    .filter(m => Math.abs(m.change) >= 0.01)
    .sort((a, b) => Math.abs(b.change) * b.weight - Math.abs(a.change) * a.weight);
}
