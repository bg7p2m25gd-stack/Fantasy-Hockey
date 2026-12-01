// Players and what they are worth in trade. No page code here.
// The weights come from data/fantrax/asset-model.json, fitted by scripts/fit_values.py.
import { parseCSV, matcher } from "./fantrax.js";
import { SKATER_CATS, GOALIE_CATS, rankSkaters, rankGoalies } from "./value.js";
import { rates } from "./matchup.js";

const number = text => Number(String(text ?? "").replace(/[$,%\s]/g, "")) || 0;

// Every player in the full Fantrax export.
export function readPlayers(text) {
  const [header, ...rows] = parseCSV(text);
  const get = (r, n) => (r[header.indexOf(n)] ?? "").trim();
  return rows.map(r => {
    const status = get(r, "Status").replace(/<[^>]*>/g, "");
    const positions = [...new Set(get(r, "Position").split(",").map(p => p.trim().replace(/^[LR]W$/, "W"))
      .filter(p => ["C", "W", "D", "G"].includes(p)))];
    return {
      fid: get(r, "ID"),
      name: get(r, "Player"),
      team: get(r, "Team"),
      positions,
      owner: status === "FA" || status === "" || /^W($|\s|\()/.test(status) ? null : status,
      age: number(get(r, "Age")) || null,
      salary: number(get(r, "Salary")) / 1e6,
      contract: get(r, "Contract"),
      score: number(get(r, "Score")),
      ros: number(get(r, "Ros")),
    };
  }).filter(p => p.name && p.positions.length);
}

// Seasons left on the deal, counting this one. "27/28" ends after 2027-28.
export function yearsLeft(contract) {
  const m = /^(\d\d)\/(\d\d)$/.exec(contract ?? "");
  return m ? Math.max(0, Number(m[2]) - 26) : 0;
}

// Adds NHL production to each Fantrax player:
//   rate  per-game (skaters) or per-start (goalies) rates, last season mixed in
//   prod  category value above replacement from those rates, or null
//   share how often they play (start) when their NHL team does, this season
export function addProduction(players, now, before) {
  const match = matcher(players);
  const teamGames = {};
  for (const p of now?.skaters ?? []) teamGames[p.team] = Math.max(teamGames[p.team] ?? 0, p.gp);

  for (const p of players) Object.assign(p, { rate: null, prod: null, share: 0, nhlId: null });
  for (const kind of ["skaters", "goalies"]) {
    const goalie = kind === "goalies";
    const games = p => (p ? (goalie ? p.gs : p.gp) : 0);
    const current = new Map((now?.[kind] ?? []).map(p => [p.id, p]));
    const previous = new Map((before?.[kind] ?? []).map(p => [p.id, p]));
    const found = [];
    for (const id of new Set([...current.keys(), ...previous.keys()])) {
      const c = current.get(id), b = previous.get(id);
      const base = c ?? b;
      const fx = match(base);
      const rate = rates(c, b, goalie);
      if (!fx || !rate || fx.nhlId !== null) continue;
      fx.nhlId = id;
      fx.team = base.team;
      fx.pos = base.pos;
      fx.rate = rate;
      fx.share = c ? Math.min(1, games(c) / (teamGames[c.team] || 1)) : 0;
      // Too few games to judge a player's production.
      if (games(c) + Math.min(15, games(b)) >= (goalie ? 8 : 15)) found.push(fx);
    }
    // Scale rates to a common sample so the category scoring can compare them.
    const sample = found.map((fx, i) => ({
      id: i, pos: fx.pos, eligible: [fx.pos], gp: 100, gs: 100,
      ...Object.fromEntries(Object.entries(fx.rate).map(([k, v]) => [k, v * 100])),
    }));
    const cats = goalie ? GOALIE_CATS : SKATER_CATS;
    const ranked = (goalie ? rankGoalies : rankSkaters)(sample, new Set(cats.map(c => c.key)), 1);
    for (const r of ranked) found[r.id].prod = r.above;
  }
  for (const p of players) p.pos ??= p.positions[0];
  return players;
}

// What the value model looks at.
export function valueInputs(p) {
  const age = p.age ?? 22;
  const production = Math.max(0, Math.min(1, ((p.prod ?? 0) + 3) / 15));
  return {
    // Proven quality, 0 to 1: Fantrax score, category production and how widely he is rostered.
    proven: p.prod === null ? 0 : 0.4 * Math.min(p.score / 90, 1) + 0.4 * production + 0.2 * p.ros / 100,
    rostered: p.ros / 100,
    youth: Math.max(0, 26 - age) / 5,
    over30: Math.max(0, age - 30) / 5,
    salary: p.salary,
    goalie: p.pos === "G" ? 1 : 0,
  };
}

// Values are in "points": a mid-first-round pick next June is 100.
export function playerValue(p, model) {
  const x = valueInputs(p), w = model.player;
  // A young player is judged by promise when that beats what he has proven.
  const quality = Math.max(x.proven, w.promise * x.rostered * Math.min(1, x.youth * 2));
  return Math.exp(w.scale + w.curve * Math.log(quality + 0.12) +
    w.star * Math.max(0, x.proven - 0.6) / 0.3 +
    w.youth * x.youth + w.over30 * x.over30 + w.salary * x.salary + w.goalie * x.goalie);
}

export function pickValue({ year, round }, model) {
  return model.rounds[round - 1] * model.perYearLater ** Math.max(0, year - 2027);
}

export const capValue = (millions, model) => millions * model.perCapMillion;

// Several smaller pieces are worth less than their sum: one star beats a package of equal total.
export function packageValue(values, model) {
  const k = model.packageExponent;
  return values.reduce((s, v) => s + v ** k, 0) ** (1 / k);
}
