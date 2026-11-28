// Loading shared by the pages.
import { readExport } from "./fantrax.js";

export const STORE = "nfhl-fantrax";
const REPO_FILES = ["data/fantrax/skaters.csv", "data/fantrax/goalies.csv"];

export async function getJSON(url) {
  const res = await fetch(url, { cache: "no-cache" });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.json();
}

// An upload saved in this browser wins over CSV files committed to the repo.
export async function loadFantrax() {
  let upload = null;
  try { upload = JSON.parse(localStorage.getItem(STORE)); } catch { /* storage blocked */ }
  if (upload) return { rows: upload.rows, source: `your upload of ${upload.date}`, uploaded: true, error: "" };

  const texts = await Promise.all(REPO_FILES.map(async url => {
    const res = await fetch(url, { cache: "no-cache" });
    return res.ok ? res.text() : null;
  }));
  try {
    const rows = texts.filter(Boolean).flatMap(readExport);
    return { rows, source: rows.length ? "the CSV files in the repo" : "", uploaded: false, error: "" };
  } catch (err) {
    return { rows: [], source: "", uploaded: false, error: `Repo CSV: ${err.message}` };
  }
}
