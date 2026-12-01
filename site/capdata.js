// Reads a Fantrax team roster export and totals it against the cap. No page code here.
import { parseCSV } from "./fantrax.js";

export const CAP = 111.5, FLOOR = 84.4;
// Cap space CBJ has received (+) or sent away (-) by trade this season, in $M.
// Update after any trade that moves cap space.
export const TRADED_CAP = -5;   // sent to Boston, Sep 26 2026
export const SLOTS = [
  { key: "Active", size: 20, counts: true },
  { key: "Bench", size: 8, counts: true },
  { key: "Minors", size: 30, counts: false },
  { key: "Injured Reserve", size: 10, counts: false },
];

function slotOf(status) {
  if (/^act/i.test(status)) return "Active";
  if (/^(bn|bench|res)/i.test(status)) return "Bench";
  if (/^min/i.test(status)) return "Minors";
  if (/^(ir|inj)/i.test(status)) return "Injured Reserve";
  return null;
}

// The export has a skater block and a goalie block, each with its own header row.
export function readRoster(text) {
  let header = null;
  const players = [];
  for (const row of parseCSV(text)) {
    if (row.includes("Player") && row.includes("Status")) { header = row; continue; }
    if (!header || row.length !== header.length) continue;
    const get = name => (row[header.indexOf(name)] ?? "").trim();
    players.push({
      name: get("Player"),
      pos: get("Eligible") || get("Pos"),
      team: get("Team"),
      slot: slotOf(get("Status")),
      status: get("Status"),
      age: Number(get("Age")) || null,
      salary: (Number(get("Salary").replace(/[$,]/g, "")) || 0) / 1e6,
      contract: get("Contract"),
    });
  }
  if (!players.length) throw new Error("not a Fantrax team roster export");
  return players;
}

export function capSummary(players) {
  const sum = list => list.reduce((t, p) => t + p.salary, 0);
  const slots = SLOTS.map(s => {
    const list = players.filter(p => p.slot === s.key);
    return { ...s, count: list.length, total: sum(list) };
  });
  // A slot code we do not recognize is counted, so room is never overstated.
  const unknown = players.filter(p => !p.slot);
  const used = slots.filter(s => s.counts).reduce((t, s) => t + s.total, 0) + sum(unknown);
  const limit = CAP + TRADED_CAP;
  return { slots, unknown, used, limit, room: limit - used };
}
