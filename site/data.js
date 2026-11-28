// Loading shared by the pages.
import { readExport } from "./fantrax.js";

// Rosters and cap hits come only from this committed Fantrax export.
const ROSTER_FILE = "data/fantrax/players.csv";

export async function getJSON(url) {
  const res = await fetch(url, { cache: "no-cache" });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.json();
}

export async function loadFantrax() {
  try {
    const res = await fetch(ROSTER_FILE, { cache: "no-cache" });
    if (!res.ok) return { rows: [], error: `No roster file (${ROSTER_FILE}).` };
    return { rows: readExport(await res.text()), error: "" };
  } catch (err) {
    return { rows: [], error: `Roster file: ${err.message}.` };
  }
}
