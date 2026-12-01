import { readRoster, capSummary, CAP, FLOOR, TRADED_CAP, SLOTS } from "./capdata.js";

const ROSTER_FILE = "data/fantrax/cbj-roster.csv";
const $ = id => document.getElementById(id);
const money = v => `$${v.toFixed(2)}M`;

function row(cells, tag = "td", textColumns = 1) {
  const tr = document.createElement("tr");
  cells.forEach((c, i) => {
    const cell = document.createElement(tag);
    cell.textContent = c;
    if (i < textColumns) cell.className = "text";
    tr.append(cell);
  });
  return tr;
}

function draw(players) {
  const s = capSummary(players);
  $("summary").textContent = s.room >= 0
    ? `${money(s.used)} of ${money(s.limit)} used. Room: ${money(s.room)}.`
    : `${money(s.used)} of ${money(s.limit)} used. Over the cap by ${money(-s.room)}.`;
  $("limit").textContent = `Limit is the ${money(CAP)} cap ${TRADED_CAP < 0 ? "less" : "plus"} ` +
    `${money(Math.abs(TRADED_CAP))} of cap space moved by trade. Floor: ${money(FLOOR)}.`;

  const notes = [];
  if (s.used < FLOOR) notes.push(`Under the floor of ${money(FLOOR)}.`);
  for (const slot of s.slots) {
    if (slot.count > slot.size) notes.push(`${slot.key}: ${slot.count} players, limit ${slot.size}.`);
  }
  if (s.unknown.length) {
    notes.push(`Unrecognized slot, counted against the cap: ${s.unknown.map(p => `${p.name} (${p.status})`).join(", ")}.`);
  }
  $("warnings").replaceChildren(...notes.map(n => {
    const p = document.createElement("p");
    p.className = "warn";
    p.textContent = n;
    return p;
  }));

  $("slots").replaceChildren(
    row(["Slot", "Players", "Cap hit", "Counts"], "th"),
    ...s.slots.map(x => row([x.key, `${x.count} of ${x.size}`, money(x.total), x.counts ? "Yes" : "No"])));

  const order = [...SLOTS.map(x => x.key), null];
  const sorted = [...players].sort((a, b) =>
    order.indexOf(a.slot) - order.indexOf(b.slot) || b.salary - a.salary || a.name.localeCompare(b.name));
  $("roster").replaceChildren(
    row(["Player", "Pos", "Team", "Slot", "Age", "Cap hit", "Contract"], "th", 4),
    ...sorted.map(p => {
      const tr = row([p.name, p.pos, p.team, p.slot ?? p.status, p.age ?? "",
        p.salary ? money(p.salary) : "–", p.contract], "td", 4);
      if (p.slot === "Minors" || p.slot === "Injured Reserve") tr.className = "out";
      return tr;
    }));
}

async function start() {
  const res = await fetch(ROSTER_FILE, { cache: "no-cache" });
  if (!res.ok) throw new Error(`no roster file (${ROSTER_FILE})`);
  draw(readRoster(await res.text()));
  $("updated").textContent = "From the committed Fantrax roster export.";
}

start().catch(err => {
  $("updated").textContent = `Could not load the cap view (${err.message}).`;
});
