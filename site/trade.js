import { loadContext, el, row, signed } from "./context.js";
import { asPlayer, asPick, asCap, assetValue, judge, offersFor, returnsFor, describeMoves, partners } from "./deals.js";
import { CATS, movers } from "./team.js";

const $ = id => document.getElementById(id);
let ctx;
const chosen = { give: new Set(), get: new Set() };   // asset keys
let theirPicks = [];
let fits = [];

const value = a => assetValue(a, ctx.model);
const partnerAssets = () => [...ctx.league.rosters[$("partner").value].map(asPlayer), ...theirPicks.map(asPick)];

function picked(side) {
  const assets = side === "give" ? ctx.myAssets : partnerAssets();
  const list = assets.filter(a => chosen[side].has(a.key));
  const cap = Number($(`${side}-cap`).value) || 0;
  return cap > 0 ? [...list, asCap(cap)] : list;
}

function drawSide(side) {
  const assets = (side === "give" ? ctx.myAssets : partnerAssets()).sort((a, b) => value(b) - value(a));
  $(side).replaceChildren(row(["Asset", "Pos", "Age", "Cap $M", "Value"], "th"), ...assets.map(a => {
    const box = el("input");
    box.type = "checkbox";
    box.checked = chosen[side].has(a.key);
    box.onchange = () => {
      box.checked ? chosen[side].add(a.key) : chosen[side].delete(a.key);
      drawResult();
    };
    const label = el("label");
    label.append(box, ` ${a.label}`);
    const p = a.player;
    return row([label, p ? p.positions.join(",") : "", p?.age ?? "", p ? p.salary.toFixed(2) : "",
      value(a).toFixed(0)]);
  }));
}

function drawResult() {
  const give = picked("give"), get = picked("get"), partner = $("partner").value;
  if (!give.length && !get.length) {
    $("verdict").textContent = "";
    $("detail").replaceChildren();
    $("cats").replaceChildren();
    return;
  }
  const r = judge(give, get, partner, ctx);
  $("verdict").textContent = r.verdict;
  const lines = [
    `Value: you give ${r.gave.toFixed(0)}, you get ${r.got.toFixed(0)}.`,
    `Your weekly points: ${r.mine.before.points.toFixed(2)} → ${r.mine.after.points.toFixed(2)} ` +
      `(${signed(r.mine.after.points - r.mine.before.points)}). ${partner}: ${signed(r.theirs.after.points - r.theirs.before.points)}.`,
    `Your cap room after: $${r.room.toFixed(2)}M.`,
  ];
  const moves = movers(r.mine.before, r.mine.after);
  if (moves.length) lines.push(`Biggest changes for you: ${describeMoves(moves, 4)}.`);
  $("detail").replaceChildren(...lines.map(t => el("p", t)));
  if (r.room < 0) $("detail").append(el("p", "This puts you over the cap.", "warn"));
  $("cats").replaceChildren(row(["Category", "Win chance now", "After"], "th"), ...CATS.map(c => row([
    c.label, `${Math.round(r.mine.before.byCat[c.key] * 100)}%`, `${Math.round(r.mine.after.byCat[c.key] * 100)}%`])));
}

function fillTargets() {
  const shop = $("mode").value === "shop";
  const roster = ctx.league.rosters[shop ? ctx.me : $("partner").value];
  $("target").replaceChildren(...[...roster].sort((a, b) => value(asPlayer(b)) - value(asPlayer(a)))
    .map(p => new Option(`${p.name} (${p.positions.join(",")}, ${value(asPlayer(p)).toFixed(0)})`, p.fid)));
  $("partner").parentElement.hidden = false;
  $("offers").replaceChildren();
  $("offer-note").textContent = "";
}

function load(offer) {
  $("partner").value = offer.partner;
  theirPicks = [];
  chosen.give = new Set(offer.give.map(a => a.key));
  chosen.get = new Set(offer.get.map(a => a.key));
  for (const id of ["give-cap", "get-cap"]) $(id).value = "0";
  $("get-title").textContent = `You get from ${offer.partner}`;
  drawSide("give");
  drawSide("get");
  drawResult();
  $("verdict").scrollIntoView({ block: "center" });
}

function find() {
  const shop = $("mode").value === "shop";
  const player = ctx.players.find(p => p.fid === $("target").value);
  if (!player) return;
  const offers = shop ? returnsFor(player, ctx) : offersFor(player, $("partner").value, ctx.myAssets, ctx);
  $("offer-note").textContent = offers.length
    ? shop ? `Returns of about equal value for ${player.name}, best for your lineup first. Any team.`
      : `Fair prices for ${player.name}, the ones that cost your lineup least first.`
    : "Nothing of fair value fits under your cap. Try another player, or evaluate by hand with cap space added.";
  $("offers").replaceChildren(...(offers.length ? [row(["You give", "You get", "Partner", "Your weekly pts", "Theirs", ""], "th", 3)] : []),
    ...offers.map(o => {
      const button = el("button", "Open");
      button.onclick = () => load(o);
      return row([o.give.map(a => a.label).join(" + "), o.get.map(a => a.label).join(" + "), o.partner,
        signed(o.mine), signed(o.theirs), button], "td", 3);
    }));
}

function changePartner() {
  theirPicks = [];
  chosen.get.clear();
  $("get-title").textContent = `You get from ${$("partner").value}`;
  fillTargets();
  drawSide("get");
  drawResult();
}

const ORDERS = {
  // Both sides need a reason to deal, so a one-sided fit ranks low.
  both: f => Math.sqrt(f.offer * f.need) + (f.offer + f.need) / 10,
  offer: f => f.offer,
  need: f => f.need,
};

function drawPartners() {
  const score = ORDERS[$("partner-order").value] ?? ORDERS.both;
  const cats = (list, theirs) => list.slice(0, 3).map(m =>
    `${m.label} (you ${ctx.league.rank(ctx.me, m.key)}, ${theirs} ${ctx.league.rank(theirs, m.key)})`).join(", ") || "Nothing much";
  const names = list => list.map(x => `${x.player.name} (${x.worth.toFixed(0)})`).join(", ") || "No clear fit";
  $("partners").replaceChildren(
    row(["Team", "You are strong, they are weak", "They are strong, you are weak", "Could send (value)", "Could ask for (value)", ""], "th", 5),
    ...[...fits].sort((a, b) => score(b) - score(a)).map(f => {
      const button = el("button", "Pick");
      button.onclick = () => {
        $("partner").value = f.code;
        $("mode").value = "get";
        changePartner();
        $("mode").scrollIntoView({ block: "start" });
      };
      return row([f.code, cats(f.iHelp, f.code), cats(f.theyHelp, f.code), names(f.send), names(f.ask), button], "td", 5);
    }));
}

async function start() {
  ctx = await loadContext();
  const teams = Object.keys(ctx.league.rosters).filter(c => c !== ctx.me).sort();
  $("partner").replaceChildren(...teams.map(t => new Option(t)));
  $("pick").replaceChildren(...[2027, 2028].flatMap(y => [1, 2, 3, 4, 5].map(r => new Option(`${y} round ${r}`, `${y}:${r}`))));
  const fit = ctx.model.fit;
  $("fit-note").textContent = `Weights are fitted to ${fit.trades} past trades in this league. On trades it had not ` +
    `seen, the two sides came out within ${Math.round(fit.typicalGap * 100)}% of each other half the time ` +
    `(counting assets alone: ${Math.round(fit.typicalGapByCount * 100)}%). Treat a value as a rough guide, not a price.`;
  $("updated").textContent = `NHL stats updated ${new Date(ctx.meta.updated).toLocaleString()}. Your cap room: $${ctx.capRoom.toFixed(2)}M.`;

  fits = partners(ctx);
  $("partner-order").onchange = drawPartners;
  drawPartners();
  $("mode").onchange = fillTargets;
  $("partner").onchange = changePartner;
  $("find").onclick = find;
  for (const id of ["give-cap", "get-cap"]) $(id).oninput = drawResult;
  $("add-pick").onclick = () => {
    const [year, round] = $("pick").value.split(":").map(Number);
    const pick = { year, round };
    if (!theirPicks.some(p => p.year === year && p.round === round)) theirPicks.push(pick);
    chosen.get.add(asPick(pick).key);
    drawSide("get");
    drawResult();
  };
  $("get-title").textContent = `You get from ${$("partner").value}`;
  fillTargets();
  drawSide("give");
  drawSide("get");
}

start().catch(err => {
  $("updated").textContent = `Could not load the trade tool (${err.message}).`;
});
