// Read Fantrax player exports and match them to NHL players.

export function parseCSV(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  text = text.replace(/^﻿/, "");
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      rows.push(row); row = [];
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => c !== ""));
}

// Cap hit in millions, or null.
function salary(text) {
  const n = Number(String(text ?? "").replace(/[$,\s]/g, ""));
  if (!Number.isFinite(n) || n <= 0) return null;
  return n > 1000 ? n / 1e6 : n;
}

export function readExport(text) {
  const [header, ...rows] = parseCSV(text);
  const col = name => (header ?? []).findIndex(h => h.trim().toLowerCase() === name);
  const at = Object.fromEntries(
    ["player", "team", "position", "status", "salary", "contract", "age"].map(n => [n, col(n)]));
  const missing = ["player", "position", "salary"].filter(n => at[n] < 0);
  if (missing.length) throw new Error(`not a Fantrax player export: no ${missing.join(", ")} column`);

  const get = (r, n) => (at[n] < 0 ? "" : (r[at[n]] ?? "").trim());
  return rows.map(r => {
    const status = get(r, "status").replace(/<[^>]*>/g, "");  // waivers arrive with HTML
    return {
      name: get(r, "player"),
      team: get(r, "team"),
      positions: [...new Set(get(r, "position").split(",")
        .map(p => p.trim())
        .map(p => (p === "LW" || p === "RW" ? "W" : p))
        .filter(p => ["C", "W", "D", "G"].includes(p)))],
      // FA = free agent, "W ..." = on waivers; anything else is a franchise code.
      owner: status === "FA" || status === "" || /^W($|\s|\()/.test(status) ? null : status,
      status,
      salary: salary(get(r, "salary")),
      contract: get(r, "contract"),
    };
  }).filter(r => r.name);
}

const plain = s => s.normalize("NFD").replace(/[̀-ͯ]/g, "")
  .toLowerCase().replace(/[^a-z ]/g, "").replace(/\s+/g, " ").trim();
const lastName = s => plain(s).split(" ").slice(1).join(" ");
const group = pos => (pos === "D" || pos === "G" ? pos : "F");
const sameGroup = (row, p) => row.positions.some(x => group(x) === group(p.pos));

// Returns a function: NHL player -> Fantrax row or undefined.
export function matcher(rows) {
  const byName = new Map(), byLast = new Map();
  const add = (map, key, row) => map.set(key, [...(map.get(key) ?? []), row]);
  for (const row of rows) {
    add(byName, plain(row.name), row);
    add(byLast, lastName(row.name), row);
  }
  // Only accept a match when exactly one candidate is left.
  const narrow = (candidates, p) => {
    let list = candidates.filter(r => sameGroup(r, p));
    if (list.length > 1) list = list.filter(r => r.team === p.team);
    if (list.length > 1) list = list.filter(r => r.positions.includes(p.pos));
    return list.length === 1 ? list[0] : undefined;
  };
  return p => {
    const exact = byName.get(plain(p.name));
    if (exact) return narrow(exact, p);
    // Nicknames (Matt / Matthew): same last name, first initial and NHL team.
    const initial = plain(p.name)[0];
    return narrow((byLast.get(lastName(p.name)) ?? [])
      .filter(r => plain(r.name)[0] === initial && r.team === p.team), p);
  };
}
