import { loadContext, el, row } from "./context.js";
import { targets, cuts } from "./deals.js";
import { CATS } from "./team.js";

const $ = id => document.getElementById(id);
const ORDER = ["Shop for cap room", "Release or add to a deal", "Sell candidate", "First to drop for a spot",
  "Check health first", "Keep"];
let ctx, wanted = [];

function drawTargets() {
  const who = $("who").value, pos = $("pos").value, key = $("order").value;
  const list = wanted
    .filter(t => !who || (who === "free" ? !t.player.owner : Boolean(t.player.owner)))
    .filter(t => !pos || t.player.positions.includes(pos))
    .filter(t => !$("fits").checked || t.player.salary <= ctx.capRoom)
    .sort((a, b) => b[key] - a[key])
    .slice(0, 25);
  $("targets").replaceChildren(
    row(["Player", "Pos", "Owner", "Why", "Cap $M", "Value", "Gain"], "th", 4),
    ...list.map(t => row([t.player.name, t.player.positions.join(","), t.player.owner ?? "Unowned",
      t.reasons.join(" "), t.player.salary.toFixed(2), t.worth.toFixed(0), `+${t.gain.toFixed(2)}`], "td", 4)));
  if (!list.length) $("targets").append(row(["No one matches these filters."]));
}

async function start() {
  ctx = await loadContext();
  const mine = ctx.league.evaluate(ctx.me);
  $("updated").textContent = `NHL stats updated ${new Date(ctx.meta.updated).toLocaleString()}. Your cap room: $${ctx.capRoom.toFixed(2)}M.`;
  $("summary").textContent = `${mine.points.toFixed(1)} of 18 category points in an average week.`;
  $("cats").replaceChildren(row(["Category", "Rank of 24", "Win chance"], "th"),
    ...CATS.map(c => ({ c, p: mine.byCat[c.key] })).sort((a, b) => a.p - b.p).map(({ c, p }) =>
      row([`${c.label}${c.weight > 1 ? " ×2" : ""}`, ctx.league.rank(ctx.me, c.key), `${Math.round(p * 100)}%`])));

  wanted = targets(ctx, ctx.players);
  for (const id of ["who", "pos", "order", "fits"]) $(id).onchange = drawTargets;
  drawTargets();

  const list = cuts(ctx)
    .sort((a, b) => ORDER.indexOf(a.action) - ORDER.indexOf(b.action) || a.worth - b.worth);
  $("cuts").replaceChildren(
    row(["Player", "Suggestion", "Why", "Slot", "Cap $M", "Value"], "th", 3),
    ...list.map(c => {
      const tr = row([c.player.name, c.action, c.why.join(" "), c.slot, c.player.salary.toFixed(2),
        c.worth.toFixed(0)], "td", 3);
      if (c.action === "Keep") tr.className = "out";
      return tr;
    }));
}

start().catch(err => {
  $("updated").textContent = `Could not load the advice (${err.message}).`;
});
