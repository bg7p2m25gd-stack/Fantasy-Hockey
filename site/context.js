// Loads everything the trade and advice pages share.
import { getJSON } from "./data.js";
import { readPlayers, addProduction } from "./assets.js";
import { readRoster, capSummary } from "./capdata.js";
import { league } from "./team.js";
import { assetValue, asPlayer, asPick } from "./deals.js";

export const ME = "CBJ";
const DIR = "data/fantrax";

async function getText(url) {
  const res = await fetch(url, { cache: "no-cache" });
  if (!res.ok) throw new Error(`missing ${url}`);
  return res.text();
}

export async function loadContext() {
  const meta = await getJSON("data/meta.json");
  const [stats, playersText, rosterText, model, picks] = await Promise.all([
    Promise.all(meta.seasons.map(s => getJSON(`data/stats-${s}.json`))),
    getText(`${DIR}/players.csv`),
    getText(`${DIR}/cbj-roster.csv`),
    getJSON(`${DIR}/asset-model.json`),
    getJSON(`${DIR}/cbj-picks.json`),
  ]);
  const players = addProduction(readPlayers(playersText), stats[0], stats[1] ?? stats[0]);

  // Slots (and who is mine) come from the roster export, which is the newer, exact source.
  const roster = readRoster(rosterText);
  const slots = new Map();
  const mine = new Set();
  for (const r of roster) {
    const found = players.filter(p => p.name === r.name);
    const p = found.length > 1 ? found.find(x => x.team === r.team) ?? found.find(x => x.owner === ME) : found[0];
    if (!p) continue;
    p.owner = ME;
    slots.set(p.fid, r.slot);
    mine.add(p);
  }
  for (const p of players) if (p.owner === ME && !mine.has(p)) p.owner = null;

  const ctx = { meta, players, model, slots, me: ME, capRoom: capSummary(roster).room, league: league(players) };
  ctx.myAssets = [...ctx.league.rosters[ME].map(asPlayer), ...picks.map(asPick)];
  // Value levels that mark a roster spot as expendable or valuable.
  const values = Object.values(ctx.league.rosters).flat()
    .map(p => assetValue(asPlayer(p), model)).sort((a, b) => a - b);
  const at = q => values[Math.floor(q * (values.length - 1))];
  ctx.levels = { low: at(0.35), high: at(0.75) };
  return ctx;
}

export const el = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};

export function row(cells, tag = "td", textColumns = 1) {
  const tr = el("tr");
  cells.forEach((c, i) => {
    const cell = el(tag, undefined, i < textColumns ? "text" : "");
    if (c !== null && typeof c === "object") cell.append(c);
    else cell.textContent = c;
    tr.append(cell);
  });
  return tr;
}

export const signed = (v, digits = 2) => `${v > 0 ? "+" : ""}${v.toFixed(digits)}`;
