// Category values for weekly head-to-head. No DOM code in here.

export const TEAMS = 24;

// A category score is "how far above the league's typical starter this player's
// week is", divided by how much that category swings: the spread between players
// plus the week-to-week noise of one player (noise(mean) = variance of a week).
export const SKATER_CATS = [
  { key: "g",   label: "G",    weight: 1, noise: m => m },
  { key: "a",   label: "A",    weight: 1, noise: m => m },
  { key: "pim", label: "PIM",  weight: 1, noise: m => 3 * m }, // arrives in 2s and 5s
  { key: "sog", label: "SOG",  weight: 1, noise: m => m },
  { key: "ppg", label: "PPG",  weight: 1, noise: m => m },
  { key: "ppa", label: "PPA",  weight: 1, noise: m => m },
  { key: "shp", label: "SHP",  weight: 1, noise: m => m },
  { key: "ht",  label: "HT",   weight: 2, noise: m => m },
  { key: "hit", label: "Hits", weight: 1, noise: m => m },
  { key: "blk", label: "Blk",  weight: 1, noise: m => m },
  { key: "fow", label: "FOW",  weight: 1, noise: m => m },
];

export const GOALIE_CATS = [
  { key: "w",   label: "W",    weight: 1 },
  { key: "gaa", label: "GAA",  weight: 1 },
  { key: "svp", label: "SV%",  weight: 1 },
  { key: "sv",  label: "SV",   weight: 1 },
  { key: "so",  label: "SHO",  weight: 2 },
];

const SKATER_WEEK_GAMES = 3.3;
const GOALIE_WEEK_STARTS = 2.2;

// Starters across the league: the last of these at each position is "replacement".
export const STARTERS = { C: 4 * TEAMS, W: 8 * TEAMS, D: 6 * TEAMS, G: 2 * TEAMS };

const mean = xs => xs.reduce((s, x) => s + x, 0) / (xs.length || 1);
const variance = (xs, m) => mean(xs.map(x => (x - m) ** 2));
const sum = (rows, key) => rows.reduce((s, r) => s + r[key], 0);

function skaterWeek(p) {
  const week = {};
  for (const c of SKATER_CATS) week[c.key] = (p[c.key] / p.gp) * SKATER_WEEK_GAMES;
  return week;
}

// GAA and SV% are ratios, so a goalie counts by how much they move a team's
// ratio: goals prevented and extra saves against a typical starter's rate.
function goalieWeek(p, base) {
  const n = GOALIE_WEEK_STARTS / p.gs;
  return {
    w: p.w * n,
    sv: p.sv * n,
    so: p.so * n,
    gaa: (base.gaa * p.toi / 3600 - p.ga) * n,
    svp: (p.sv - base.svp * p.sa) * n,
  };
}

function goalieNoise(key, m, base) {
  const starts = GOALIE_WEEK_STARTS;
  if (key === "sv") return starts * 50;
  if (key === "gaa") return starts * 2.7;
  if (key === "svp") return starts * base.saPerStart * base.svp * (1 - base.svp);
  if (key === "w") return m * Math.max(0, 1 - m / starts);
  return m;
}

function score(players, weeks, pool, cats, noise) {
  const scales = cats.map(c => {
    const xs = pool.map(i => weeks[i][c.key]);
    const m = mean(xs);
    return { m, sd: Math.sqrt(variance(xs, m) + Math.max(0, noise(c, m))) || 1 };
  });
  return players.map((_, i) => {
    const z = {};
    let total = 0;
    cats.forEach((c, j) => {
      z[c.key] = (weeks[i][c.key] - scales[j].m) / scales[j].sd;
      total += c.weight * z[c.key];
    });
    return { z, total };
  });
}

const bestFirst = scores => scores.map((_, i) => i).sort((a, b) => scores[b].total - scores[a].total);

// players need .pos and .eligible (list of C/W/D, or G)
function withReplacement(players, scores) {
  const level = {};
  for (const pos of Object.keys(STARTERS)) {
    const totals = players
      .map((p, i) => (p.pos === pos ? scores[i].total : null))
      .filter(x => x !== null)
      .sort((a, b) => b - a);
    if (totals.length) level[pos] = totals[Math.min(STARTERS[pos], totals.length) - 1];
  }
  return players.map((p, i) => {
    const floor = Math.min(...p.eligible.map(pos => level[pos]).filter(x => x !== undefined));
    return { ...p, z: scores[i].z, value: scores[i].total, above: scores[i].total - floor };
  });
}

export function rankSkaters(players, activeKeys, minGames) {
  const list = players.filter(p => p.gp >= Math.max(1, minGames));
  if (!list.length) return [];
  const cats = SKATER_CATS.filter(c => activeKeys.has(c.key));
  const weeks = list.map(skaterWeek);
  const noise = (c, m) => c.noise(m);
  const size = STARTERS.C + STARTERS.W + STARTERS.D;

  // Start from everyone, then re-measure against only the startable players.
  let pool = list.map((_, i) => i);
  let scores = score(list, weeks, pool, cats, noise);
  for (let pass = 0; pass < 3; pass++) {
    const taken = { C: 0, W: 0, D: 0 };
    const next = bestFirst(scores).filter(i => taken[list[i].pos]++ < STARTERS[list[i].pos]);
    pool = next.slice(0, size);
    scores = score(list, weeks, pool, cats, noise);
  }
  return withReplacement(list, scores);
}

export function rankGoalies(players, activeKeys, minStarts) {
  const list = players.filter(p => p.gs >= Math.max(1, minStarts) && p.sa > 0 && p.toi > 0);
  if (!list.length) return [];
  const cats = GOALIE_CATS.filter(c => activeKeys.has(c.key));

  let pool = list.map((_, i) => i);
  let scores, base;
  for (let pass = 0; pass < 3; pass++) {
    const rows = pool.map(i => list[i]);
    base = {
      gaa: (sum(rows, "ga") * 3600) / sum(rows, "toi"),
      svp: sum(rows, "sv") / sum(rows, "sa"),
      saPerStart: sum(rows, "sa") / sum(rows, "gs"),
    };
    const weeks = list.map(p => goalieWeek(p, base));
    scores = score(list, weeks, pool, cats, (c, m) => goalieNoise(c.key, m, base));
    pool = bestFirst(scores).slice(0, STARTERS.G);
  }
  return withReplacement(list, scores);
}
