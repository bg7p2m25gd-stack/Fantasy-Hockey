import { SKATER_CATS, GOALIE_CATS, rankSkaters, rankGoalies } from "./value.js";
import { matcher } from "./fantrax.js";
import { getJSON, loadFantrax } from "./data.js";

const $ = id => document.getElementById(id);
const ROW_LIMIT = 300;

// Natural Stat Trick columns. "count" ones follow the per game / totals choice.
const ADVANCED = {
  skaters: [
    { key: "mins", label: "TOI", count: true, digits: 1 },
    { key: "ixg", label: "ixG", count: true, digits: 2 },
    { key: "icf", label: "iCF", count: true, digits: 2 },
    { key: "xgf", label: "xGF% 5v5", digits: 1 },
    { key: "pdo", label: "PDO 5v5", digits: 3 },
  ],
  goalies: [{ key: "gsax", label: "GSAx", count: true, digits: 2 }],
};

const state = {
  tab: "skaters",
  stats: null,
  rows: [],          // Fantrax rows
  error: "",
  min: {},           // user's minimum games, per season and tab
  off: new Set(),    // unticked categories, "skaters:g"
  sort: { key: "value", dir: -1 },
};

const cats = () => (state.tab === "skaters" ? SKATER_CATS : GOALIE_CATS);
const el = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};

// ---- Fantrax data ----

function fillOwners() {
  const owners = [...new Set(state.rows.map(r => r.owner).filter(Boolean))].sort();
  const keep = $("owner").value;
  $("owner").replaceChildren(
    new Option("Everyone", ""),
    new Option("Available (FA / waivers)", "*available"),
    ...owners.map(o => new Option(o)));
  $("owner").value = [...$("owner").options].some(o => o.value === keep) ? keep : "";
  $("owner").disabled = !state.rows.length;
  $("mincap").disabled = !state.rows.length;
}

// ---- Controls ----

function defaultMin() {
  const most = Math.max(0, ...state.stats[state.tab].map(p => (state.tab === "skaters" ? p.gp : p.gs)));
  const share = state.tab === "skaters" ? 0.3 : 0.2;
  return Math.max(1, Math.round(most * share));
}

const minKey = () => `${state.stats.season}:${state.tab}`;

function syncControls() {
  const skaters = state.tab === "skaters";
  $("tab-skaters").setAttribute("aria-pressed", skaters);
  $("tab-goalies").setAttribute("aria-pressed", !skaters);
  $("pos").parentElement.hidden = !skaters;
  $("min-label").textContent = skaters ? "GP" : "starts";
  $("min").value = state.min[minKey()] ?? defaultMin();

  const legend = $("cats").querySelector("legend");
  $("cats").replaceChildren(legend, ...cats().map(c => {
    const id = `${state.tab}:${c.key}`;
    const box = el("input");
    box.type = "checkbox";
    box.checked = !state.off.has(id);
    box.onchange = () => {
      box.checked ? state.off.delete(id) : state.off.add(id);
      render();
    };
    const label = el("label");
    label.append(box, ` ${c.label}${c.weight > 1 ? " ×2" : ""}`);
    return label;
  }));
}

// ---- Table ----

// Only the columns this season actually has.
const advancedCols = () => ADVANCED[state.tab].filter(c => state.stats[state.tab].some(p => p[c.key] != null));

function advancedValue(p, c) {
  const v = p[c.key] ?? null;
  if (v === null || !c.count || $("show").value === "total") return v;
  return p.gp ? v / p.gp : null;
}

function display(p, key) {
  const totals = $("show").value === "total";
  if (key === "gaa") return ((p.ga * 3600) / p.toi).toFixed(2);
  if (key === "svp") return (p.sv / p.sa).toFixed(3).replace(/^0/, "");
  if (totals) return String(p[key]);
  const games = state.tab === "skaters" ? p.gp : p.gs;
  return (p[key] / games).toFixed(2);
}

function sortValue(p, key) {
  if (key === "name" || key === "team" || key === "owner") return p[key] ?? "";
  if (key === "pos") return p.eligible.join("");
  if (key === "gaa") return -(p.ga * 3600) / p.toi;   // lower is better
  if (key === "svp") return p.sv / p.sa;
  const advanced = ADVANCED[state.tab].find(c => c.key === key);
  if (advanced) return advancedValue(p, advanced);
  if (cats().some(c => c.key === key)) {
    const games = state.tab === "skaters" ? p.gp : p.gs;
    return $("show").value === "total" ? p[key] : p[key] / games;
  }
  return p[key];
}

function columns() {
  const skaters = state.tab === "skaters";
  return [
    { key: "rank", label: "#" },
    { key: "name", label: "Player", text: true },
    { key: "team", label: "Team", text: true },
    { key: "pos", label: "Pos", text: true },
    { key: "owner", label: "Owner", text: true },
    { key: "salary", label: "Cap $M" },
    { key: skaters ? "gp" : "gs", label: skaters ? "GP" : "GS" },
    ...cats().map(c => ({ key: c.key, label: c.label, cat: true })),
    { key: "value", label: "Value" },
    { key: "above", label: "VAR" },
    { key: "perDollar", label: "VAR/$M" },
    ...advancedCols().map(c => ({ ...c, advanced: true })),
  ];
}

function shade(z) {
  const strength = Math.min(Math.abs(z) / 2.5, 1) * 55;
  return `color-mix(in srgb, var(${z > 0 ? "--good" : "--bad"}) ${strength.toFixed(0)}%, transparent)`;
}

function ranked() {
  const match = matcher(state.rows);
  const players = state.stats[state.tab].map(p => {
    const fx = state.rows.length ? match(p) : undefined;
    return {
      ...p,
      eligible: fx && p.pos !== "G" && fx.positions.length ? fx.positions.filter(x => x !== "G") : [p.pos],
      matched: Boolean(fx),
      owner: fx ? fx.owner ?? (fx.status || "FA") : null,
      available: Boolean(fx) && !fx.owner,
      salary: fx?.salary ?? null,
      contract: fx?.contract ?? "",
    };
  }).map(p => (p.eligible.length ? p : { ...p, eligible: [p.pos] }));

  const active = new Set(cats().filter(c => !state.off.has(`${state.tab}:${c.key}`)).map(c => c.key));
  const min = Number($("min").value) || 1;
  const rank = state.tab === "skaters" ? rankSkaters : rankGoalies;
  return rank(players, active, min).map(p => ({
    ...p,
    perDollar: p.salary ? p.above / p.salary : null,
  }));
}

function render() {
  const all = ranked();
  const pos = state.tab === "skaters" ? $("pos").value : "";
  const owner = $("owner").value;
  const minCap = Number($("mincap").value) || 0;
  const q = $("search").value.trim().toLowerCase();

  // Another season may not have the column being sorted on.
  if (!columns().some(c => c.key === state.sort.key)) state.sort = { key: "value", dir: -1 };
  const { key, dir } = state.sort;
  const shown = all
    .filter(p => !pos || p.eligible.includes(pos))
    .filter(p => !owner || (owner === "*available" ? p.available : p.owner === owner))
    .filter(p => !minCap || (p.salary ?? 0) >= minCap)
    .filter(p => !q || p.name.toLowerCase().includes(q) || p.team.toLowerCase() === q)
    .sort((a, b) => {
      const x = sortValue(a, key), y = sortValue(b, key);
      // Blanks always go last.
      if (x === null || x === "") return 1;
      if (y === null || y === "") return -1;
      return dir * (typeof x === "string" ? x.localeCompare(y) : x - y);
    });

  const cols = columns();
  const head = el("tr");
  for (const c of cols) {
    const th = el("th", undefined, c.text ? "text" : "");
    if (c.key === "rank") th.textContent = c.label;
    else {
      const button = el("button", c.label);
      button.onclick = () => {
        state.sort = state.sort.key === c.key
          ? { key: c.key, dir: -state.sort.dir }
          : { key: c.key, dir: c.text ? 1 : -1 };
        render();
      };
      th.append(button);
      if (state.sort.key === c.key) th.setAttribute("aria-sort", state.sort.dir > 0 ? "ascending" : "descending");
    }
    head.append(th);
  }
  $("table").tHead.replaceChildren(head);

  $("table").tBodies[0].replaceChildren(...shown.slice(0, ROW_LIMIT).map((p, i) => {
    const tr = el("tr");
    for (const c of cols) {
      let text;
      if (c.key === "rank") text = i + 1;
      else if (c.cat) text = display(p, c.key);
      else if (c.advanced) {
        const v = advancedValue(p, c);
        // Totals of attempts and minutes read better without decimals.
        const whole = c.count && $("show").value === "total" && c.key !== "ixg" && c.key !== "gsax";
        text = v === null ? "–" : v.toFixed(whole ? 0 : c.digits);
      }
      else if (c.key === "pos") text = p.eligible.join(",");
      else if (c.key === "owner") text = p.owner ?? "–";
      else if (c.key === "salary") text = p.salary?.toFixed(2) ?? "–";
      else if (c.key === "value" || c.key === "above") text = p[c.key].toFixed(2);
      else if (c.key === "perDollar") text = p.perDollar?.toFixed(2) ?? "–";
      else text = p[c.key];
      const td = el("td", text, c.text ? "text" : "");
      if (c.cat && !state.off.has(`${state.tab}:${c.key}`)) td.style.background = shade(p.z[c.key]);
      if (c.key === "salary" && p.contract) td.title = `Contract: ${p.contract}`;
      tr.append(td);
    }
    return tr;
  }));

  $("count").textContent = shown.length > ROW_LIMIT
    ? `Showing the first ${ROW_LIMIT} of ${shown.length} players. Filter or search to see the rest.`
    : `${shown.length} players.`;

  const unmatched = all.filter(p => !p.matched);
  let note = "Cap hits, owners and value per dollar are blank.";
  if (state.rows.length) {
    note = `Cap hits and owners from the committed Fantrax export. ${all.length - unmatched.length} of ${all.length} ranked players matched.`;
    if (unmatched.length) {
      const names = unmatched.sort((a, b) => b.value - a.value).slice(0, 8).map(p => p.name);
      note += ` Unmatched include: ${names.join(", ")}.`;
    }
  }
  $("nst-note").hidden = !advancedCols().length;
  $("fantrax-note").textContent = state.error ? `${state.error} ${note}` : note;
}

// ---- Start ----

async function loadSeason(season) {
  state.stats = await getJSON(`data/stats-${season}.json`);
  syncControls();
  render();
}

async function start() {
  const meta = await getJSON("data/meta.json");
  $("updated").textContent = `NHL stats updated ${new Date(meta.updated).toLocaleString()}`;
  const label = s => `${String(s).slice(0, 4)}-${String(s).slice(6)}`;
  $("season").replaceChildren(...meta.seasons.map(s => new Option(label(s), s)));
  Object.assign(state, await loadFantrax());
  fillOwners();

  $("season").onchange = () => loadSeason($("season").value).catch(fail);
  for (const tab of ["skaters", "goalies"]) {
    $(`tab-${tab}`).onclick = () => {
      state.tab = tab;
      state.sort = { key: "value", dir: -1 };
      syncControls();
      render();
    };
  }
  for (const id of ["show", "pos", "owner"]) $(id).onchange = render;
  for (const id of ["mincap", "search"]) $(id).oninput = render;
  $("min").onchange = () => {
    state.min[minKey()] = Number($("min").value) || 1;
    render();
  };
  await loadSeason(meta.seasons[0]);
}

function fail(err) {
  $("updated").textContent = `Could not load data (${err.message}). Run scripts/fetch_data.py or check the GitHub Action.`;
}

start().catch(fail);
