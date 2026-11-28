import { SKATER_CATS, GOALIE_CATS, rankSkaters, rankGoalies } from "./value.js";
import { matcher } from "./fantrax.js";
import { getJSON, loadFantrax } from "./data.js";
import { rates, project, compare, weeks, MIN_SKATER_GP } from "./matchup.js";

const MY_TEAM = "CBJ";
const PREFS = "nfhl-planner";
const $ = id => document.getElementById(id);

let players = [];   // every NHL player on a fantasy roster
let games = [];
let allWeeks = [];
let prefs = { mine: MY_TEAM, theirs: "", status: {} };

const el = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};

function row(cells, tag = "td") {
  const tr = el("tr");
  cells.forEach((c, i) => tr.append(el(tag, c, i === 0 ? "text" : "")));
  return tr;
}

function savePrefs() {
  try { localStorage.setItem(PREFS, JSON.stringify(prefs)); } catch { /* storage blocked */ }
}

// Today in the NHL's time zone, as YYYY-MM-DD.
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });

// ---- Players ----

function buildPlayers(now, before, fantraxRows) {
  const match = matcher(fantraxRows);
  const out = [];
  // Games each NHL team has played, taken from its busiest skater (goalies rest too often to tell).
  const teamGames = {};
  for (const p of now?.skaters ?? []) teamGames[p.team] = Math.max(teamGames[p.team] ?? 0, p.gp);
  for (const kind of ["skaters", "goalies"]) {
    const goalie = kind === "goalies";
    const current = new Map((now?.[kind] ?? []).map(p => [p.id, p]));
    const previous = new Map(before[kind].map(p => [p.id, p]));
    const ids = new Set([...current.keys(), ...previous.keys()]);

    // One value per player, from the blended rates scaled to a common sample.
    const list = [];
    for (const id of ids) {
      const c = current.get(id), b = previous.get(id);
      const base = c ?? b;
      const rate = rates(c, b, goalie);
      list.push({ id, base, c, rate });
    }
    const sample = list.filter(x => x.rate && (x.c?.[goalie ? "gs" : "gp"] ?? 0) >= (goalie ? 3 : 5))
      .map(x => {
        const totals = Object.fromEntries(Object.entries(x.rate).map(([k, v]) => [k, v * 100]));
        return { id: x.id, pos: x.base.pos, eligible: [x.base.pos], gp: 100, gs: 100, ...totals };
      });
    const cats = goalie ? GOALIE_CATS : SKATER_CATS;
    const ranked = (goalie ? rankGoalies : rankSkaters)(sample, new Set(cats.map(k => k.key)), 1);
    const value = new Map(ranked.map(p => [p.id, p.value]));
    const floor = Math.min(0, ...value.values());

    for (const { id, base, c, rate } of list) {
      const fx = match(base);
      if (!fx?.owner) continue;
      const eligible = goalie ? ["G"] : fx.positions.filter(x => x !== "G");
      const played = c ? (goalie ? c.gs : c.gp) : 0;
      out.push({
        id,
        name: base.name,
        team: base.team,
        pos: base.pos,
        eligible: eligible.length ? eligible : [base.pos],
        owner: fx.owner,
        rate,
        // Players without enough games to rank sit behind everyone who has them.
        value: value.get(id) ?? floor - 1,
        played,
        autoShare: c ? Math.min(1, played / (teamGames[c.team] || 1)) : 0,
      });
    }
  }
  return out;
}

function rosterOf(code) {
  return players.filter(p => p.owner === code).map(p => {
    const status = prefs.status[p.id] ?? "auto";
    return { ...p, status, share: status === "out" ? 0 : status === "full" ? 1 : p.autoShare };
  });
}

// ---- Drawing ----

const fmt = (key, v) => {
  if (v === null) return "–";
  if (key === "gaa") return v.toFixed(2);
  if (key === "svp") return v.toFixed(3).replace(/^0/, "");
  return v.toFixed(v < 10 ? 1 : 0);
};

function drawCategories(result, mine, theirs) {
  const head = row(["Category", mine, theirs, "Win", "Tie"], "th");
  $("cats").replaceChildren(head, ...result.rows.map(r => {
    const tr = row([
      `${r.label}${r.weight > 1 ? " ×2" : ""}`,
      fmt(r.key, r.a),
      fmt(r.key, r.b),
      `${Math.round(r.win * 100)}%`,
      r.tie >= 0.005 ? `${Math.round(r.tie * 100)}%` : "",
    ]);
    const lean = r.win + r.tie / 2 - 0.5;
    tr.cells[3].style.background =
      `color-mix(in srgb, var(${lean > 0 ? "--good" : "--bad"}) ${Math.round(Math.abs(lean) * 110)}%, transparent)`;
    return tr;
  }));
}

function drawWarnings(sides, partial) {
  const notes = [];
  for (const [code, p] of sides) {
    if (!partial && p.skaterGames < MIN_SKATER_GP) {
      notes.push(`${code}: about ${p.skaterGames.toFixed(0)} skater games, under the minimum of ${MIN_SKATER_GP}.`);
    }
    if (!partial && p.noStart > 0.05) {
      notes.push(`${code}: ${Math.round(p.noStart * 100)}% chance of no goalie start.`);
    }
  }
  $("warnings").replaceChildren(...notes.map(n => el("p", n, "warn")));
}

function drawDays(dates, mine, a, theirs, b) {
  const label = d => new Date(`${d}T12:00:00Z`)
    .toLocaleDateString("en-CA", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  const cell = d => `${d.skaters} sk, ${d.goalies} G${d.benched ? ` (${d.benched} benched)` : ""}`;
  $("days").replaceChildren(
    row(["Day", mine, theirs], "th"),
    ...dates.map((date, i) => row([label(date), cell(a.days[i]), cell(b.days[i])])),
    row(["Expected skater games", a.skaterGames.toFixed(1), b.skaterGames.toFixed(1)]),
    row(["Expected goalie starts", a.starts.toFixed(1), b.starts.toFixed(1)]));
}

function drawRoster(roster, projection) {
  const head = row(["Player", "Team", "Pos", "Status", "Plays", "NHL games", "In lineup", "Expected"], "th");
  const sorted = [...roster].sort((x, y) =>
    (x.pos === "G") - (y.pos === "G") || (x.status === "out") - (y.status === "out") || y.value - x.value);
  $("roster").replaceChildren(head, ...sorted.map(p => {
    const use = projection.byPlayer.get(p.id);
    const tr = row([p.name, p.team, p.eligible.join(","), "", `${Math.round(p.share * 100)}%`,
      use.games, use.used, use.expected.toFixed(1)]);
    const select = el("select");
    select.setAttribute("aria-label", `Status for ${p.name}`);
    select.append(new Option("Auto", "auto"), new Option("Every game", "full"), new Option("Out", "out"));
    select.value = p.status;
    select.onchange = () => {
      if (select.value === "auto") delete prefs.status[p.id];
      else prefs.status[p.id] = select.value;
      savePrefs();
      render();
    };
    tr.cells[3].append(select);
    if (!p.share) tr.className = "out";
    return tr;
  }));
}

function render() {
  const mine = $("mine").value, theirs = $("theirs").value;
  const week = allWeeks[Number($("week").value)];
  const partial = $("span").value === "left";
  const dates = partial ? week.filter(d => d >= today()) : week;

  const myRoster = rosterOf(mine), theirRoster = rosterOf(theirs);
  const a = project(myRoster, games, dates), b = project(theirRoster, games, dates);
  const result = compare(a, b);

  $("summary").textContent = dates.length
    ? `Projected category points: ${mine} ${result.points.toFixed(1)}, ${theirs} ${(result.total - result.points).toFixed(1)} (of ${result.total})`
    : "No days left in this week.";
  drawWarnings([[mine, a], [theirs, b]], partial);
  drawCategories(result, mine, theirs);
  drawDays(dates, mine, a, theirs, b);
  const showMine = $("roster-side").value === "mine";
  drawRoster(showMine ? myRoster : theirRoster, showMine ? a : b);
}

// ---- Start ----

async function start() {
  const [meta, schedule, fantrax] = await Promise.all(
    [getJSON("data/meta.json"), getJSON("data/schedule.json"), loadFantrax()]);
  if (!fantrax.rows.length) {
    $("updated").textContent = `${fantrax.error} Load your Fantrax export on the Rankings page first.`;
    return;
  }
  try { prefs = { ...prefs, ...JSON.parse(localStorage.getItem(PREFS)) }; } catch { /* storage blocked */ }

  // meta.seasons is newest first. Before opening night only last season exists.
  const stats = await Promise.all(meta.seasons.map(s => getJSON(`data/stats-${s}.json`)));
  const hasCurrent = meta.seasons[0] === schedule.season;
  players = buildPlayers(hasCurrent ? stats[0] : null, stats[hasCurrent ? 1 : 0], fantrax.rows);
  games = schedule.games;
  allWeeks = weeks(games);

  $("updated").textContent =
    `NHL stats updated ${new Date(meta.updated).toLocaleString()}. Rosters from ${fantrax.source}.`;

  $("week").replaceChildren(...allWeeks.map((w, i) => new Option(`${i + 1}: ${w[0]} to ${w[6]}`, i)));
  const upcoming = allWeeks.findIndex(w => w[6] >= today());
  $("week").value = String(upcoming < 0 ? allWeeks.length - 1 : upcoming);

  const owners = [...new Set(players.map(p => p.owner))].sort();
  for (const id of ["mine", "theirs"]) $(id).replaceChildren(...owners.map(o => new Option(o)));
  $("mine").value = owners.includes(prefs.mine) ? prefs.mine : owners[0];
  $("theirs").value = owners.includes(prefs.theirs) ? prefs.theirs : owners.find(o => o !== $("mine").value);

  for (const id of ["week", "span", "roster-side"]) $(id).onchange = render;
  for (const id of ["mine", "theirs"]) {
    $(id).onchange = () => {
      prefs[id] = $(id).value;
      savePrefs();
      render();
    };
  }
  render();
}

start().catch(err => {
  $("updated").textContent = `Could not load the planner (${err.message}).`;
});
