// Judging and building trades, and roster advice. No page code here.
import { playerValue, pickValue, capValue, packageValue, yearsLeft } from "./assets.js";
import { lineup, movers, CATS } from "./team.js";

export const asPlayer = p => ({ kind: "player", key: `p:${p.fid}`, player: p, label: p.name });
export const asPick = pick => ({
  kind: "pick", key: `k:${pick.year}:${pick.round}:${pick.from ?? ""}`, pick,
  label: `${pick.year} round ${pick.round}${pick.from ? ` (${pick.from})` : ""}`,
});
export const asCap = millions => ({ kind: "cap", key: "cap", millions, label: `$${millions}M cap space` });

export function assetValue(a, model) {
  if (a.kind === "player") return a.player.worth ??= playerValue(a.player, model);
  return a.kind === "pick" ? pickValue(a.pick, model) : capValue(a.millions, model);
}

const players = assets => assets.filter(a => a.kind === "player").map(a => a.player);
const capSpace = assets => assets.filter(a => a.kind === "cap").reduce((s, a) => s + a.millions, 0);
export const sideValue = (assets, model) => packageValue(assets.map(a => assetValue(a, model)), model);

// ctx: { model, league, me, slots: Map(fid -> slot), capRoom }
// My cap room after a trade. Incoming salaries are assumed to count against the cap.
export function roomAfter(give, get, ctx) {
  const counted = p => !/Minors|Injured/.test(ctx.slots.get(p.fid) ?? "");
  const out = players(give).filter(counted).reduce((s, p) => s + p.salary, 0);
  const into = players(get).reduce((s, p) => s + p.salary, 0);
  return ctx.capRoom + out - into + capSpace(get) - capSpace(give);
}

export function judge(give, get, partner, ctx) {
  const { model, league, me } = ctx;
  const gave = sideValue(give, model), got = sideValue(get, model);
  const ratio = gave && got ? got / gave : 0;
  const within = 1 + model.fit.typicalGap;
  const verdict = !gave || !got ? "Add something to both sides."
    : ratio > within ? "Clearly in your favour. Expect them to say no."
    : ratio > 1.1 ? "Leans your way, within the normal range of this league's trades."
    : ratio >= 1 / 1.1 ? "Even."
    : ratio >= 1 / within ? "Leans their way, within the normal range of this league's trades."
    : "You are giving up clearly more than you get.";
  const mine = { before: league.evaluate(me), after: league.after(me, players(give), players(get)) };
  const theirs = { before: league.evaluate(partner), after: league.after(partner, players(get), players(give)) };
  return { gave, got, ratio, verdict, mine, theirs, room: roomAfter(give, get, ctx) };
}

function combos(list, size, start = 0, chosen = [], out = []) {
  if (chosen.length) out.push(chosen);
  if (chosen.length < size) {
    for (let i = start; i < list.length; i++) combos(list, size, i + 1, [...chosen, list[i]], out);
  }
  return out;
}

// Packages of my assets that would be a fair price for the target.
export function offersFor(target, partner, myAssets, ctx) {
  const { model, league, me } = ctx;
  const want = assetValue(asPlayer(target), model);
  const usable = myAssets.filter(a => assetValue(a, model) >= want * 0.12 && assetValue(a, model) <= want * 1.35)
    .sort((a, b) => assetValue(b, model) - assetValue(a, model)).slice(0, 34);
  const fair = combos(usable, 3)
    .map(give => ({ give, price: sideValue(give, model) / want }))
    .filter(o => o.price >= 0.95 && o.price <= 1.25)
    .filter(o => roomAfter(o.give, [asPlayer(target)], ctx) >= 0)
    .sort((a, b) => Math.abs(a.price - 1.05) - Math.abs(b.price - 1.05))
    .slice(0, 250);
  const before = league.evaluate(me).points, theirBefore = league.evaluate(partner).points;
  const scored = fair.map(o => ({
    ...o,
    get: [asPlayer(target)],
    partner,
    mine: league.after(me, players(o.give), [target]).points - before,
  })).sort((a, b) => b.mine - a.mine || a.price - b.price);

  // Vary the list: no asset in more than three of the offers shown.
  const used = {}, seen = new Set(), shown = [];
  for (const o of scored) {
    // Which of two same-round firsts goes makes no difference to the price.
    const shape = o.give.map(a => (a.kind === "pick" ? `${a.pick.year}-${a.pick.round}` : a.key)).sort().join();
    if (seen.has(shape) || o.give.some(a => used[a.key] >= 3)) continue;
    seen.add(shape);
    o.give.forEach(a => { used[a.key] = (used[a.key] ?? 0) + 1; });
    o.theirs = league.after(partner, [target], players(o.give)).points - theirBefore;
    shown.push(o);
    if (shown.length === 8) break;
  }
  return shown;
}

// What I could get back for one of my players.
export function returnsFor(mineOut, ctx) {
  const { model, league, me } = ctx;
  const give = [asPlayer(mineOut)];
  const price = assetValue(give[0], model);
  const before = league.evaluate(me).points;
  const found = [];
  for (const [partner, roster] of Object.entries(league.rosters)) {
    if (partner === me) continue;
    for (const p of roster) {
      const value = assetValue(asPlayer(p), model);
      if (value < price * 0.8 || value > price * 1.1) continue;
      if (roomAfter(give, [asPlayer(p)], ctx) < 0) continue;
      found.push({ give, get: [asPlayer(p)], partner, price: price / value,
        mine: league.after(me, [mineOut], [p]).points - before });
    }
  }
  found.sort((a, b) => b.mine - a.mine);
  const perTeam = {}, shown = [];
  for (const o of found) {
    if ((perTeam[o.partner] = (perTeam[o.partner] ?? 0) + 1) > 2) continue;
    o.theirs = league.after(o.partner, players(o.get), [mineOut]).points - league.evaluate(o.partner).points;
    shown.push(o);
    if (shown.length === 10) break;
  }
  return shown;
}

const percent = x => `${x > 0 ? "+" : ""}${Math.round(x * 100)}%`;
export const describeMoves = (list, n = 3) => list.slice(0, n).map(m => `${m.label} ${percent(m.change)}`).join(", ");

// Players elsewhere who would raise my expected category points, with the reasons.
export function targets(ctx, allPlayers) {
  const { model, league, me } = ctx;
  const mine = league.rosters[me];
  const before = league.evaluate(me);
  const starting = lineup(mine);
  const candidates = allPlayers.filter(p => p.owner !== me && p.wk)
    .sort((a, b) => b.start - a.start);
  // The strongest starters of each group, so goalies are not crowded out.
  const pool = [...candidates.filter(p => p.pos !== "G").slice(0, 360),
    ...candidates.filter(p => p.pos === "G").slice(0, 60)];
  return pool.map(p => {
    const now = league.evaluate(me, [...mine, p]);
    const gain = now.points - before.points;
    if (gain < 0.03) return null;
    const next = new Set(lineup([...mine, p]));
    const benched = starting.filter(x => !next.has(x)).map(x => x.name);
    const worth = assetValue(asPlayer(p), model);
    const moves = movers(before, now);
    const up = moves.filter(m => m.change > 0), down = moves.filter(m => m.change < 0);
    const reasons = [`Helps most in ${describeMoves(up) || "several categories a little"}.`];
    if (down.length) reasons.push(`Costs ${describeMoves(down, 2)}.`);
    if (benched.length) reasons.push(`Takes the lineup spot of ${benched.join(", ")}.`);
    if (p.share < 0.6) reasons.push(`Has ${p.pos === "G" ? "started" : "played"} only ${Math.round(p.share * 100)}% of team games.`);
    if (p.salary > ctx.capRoom) reasons.push(`Cap hit is over your $${ctx.capRoom.toFixed(2)}M room, so salary has to go out.`);
    if (p.owner) {
      const spare = league.after(p.owner, [p]).points - league.evaluate(p.owner).points;
      reasons.push(spare > -0.15 ? `${p.owner} would barely notice the loss.` : `${p.owner} relies on this player.`);
    } else reasons.push("Unowned: claim, no trade needed.");
    return { player: p, gain, worth, perPrice: p.owner ? gain / worth : gain / 10, reasons };
  }).filter(Boolean);
}

// Every player on my roster with a recommendation.
export function cuts(ctx) {
  const { model, league, me, levels } = ctx;
  const before = league.evaluate(me);
  const list = league.rosters[me].map(p => {
    const slot = ctx.slots.get(p.fid) ?? "Unknown";
    const counts = !/Minors|Injured/.test(slot);
    const worth = assetValue(asPlayer(p), model);
    const without = league.after(me, [p]);
    return { player: p, slot, counts, worth, loss: before.points - without.points, without };
  });
  // Minor leaguers cost no cap, so only the least valuable few are worth flagging.
  const spare = new Set(list.filter(c => c.slot === "Minors" && c.worth < levels.low)
    .sort((a, b) => a.worth - b.worth).slice(0, 5));

  return list.map(c => {
    const { player: p, slot, counts, worth, loss } = c;
    const idle = loss < 0.05;
    const years = yearsLeft(p.contract);
    // Games missed make the weekly numbers unreliable, so never advise a move on them alone.
    // Goalies split starts when healthy, so only a very small share is a warning for them.
    const goalie = p.pos === "G";
    const missing = counts && p.share < (goalie ? 0.25 : 0.6);
    const cost = loss < 0.005 ? "nothing" : `only ${loss.toFixed(2)} category points a week`;

    let action = "Keep";
    const why = [];
    if (!counts) {
      if (spare.has(c)) {
        action = "First to drop for a spot";
        why.push(`Among your lowest trade values in the minors (${worth.toFixed(0)}). Costs no cap, so there is no hurry.`);
      } else why.push(`Costs no cap in ${slot}. Trade value ${worth.toFixed(0)}.`);
    } else if (missing) {
      action = "Check health first";
      why.push(p.share ? `Has ${goalie ? "started" : "played"} only ${Math.round(p.share * 100)}% of team games, so the weekly numbers may understate this player.`
        : "Has not played this season.");
      why.push(`Trade value ${worth.toFixed(0)}, cap hit $${p.salary.toFixed(2)}M.`);
    } else if (idle && p.salary >= 2.5) {
      action = "Shop for cap room";
      why.push(`$${p.salary.toFixed(2)}M against the cap, and your lineup loses ${cost} without this player.`);
    } else if (idle && worth < levels.low) {
      action = "Release or add to a deal";
      why.push(`Low trade value (${worth.toFixed(0)}), and your lineup loses ${cost} without this player.`);
    } else if (idle && worth >= levels.high) {
      action = "Sell candidate";
      why.push(`Worth ${worth.toFixed(0)} in trade, but your lineup loses ${cost} without this player.`);
    } else if (!idle) {
      why.push(`Worth ${loss.toFixed(2)} category points a week to you (${describeMoves(movers(c.without, before))}).`);
    } else {
      why.push(`Little weekly effect, but not an obvious one to move (value ${worth.toFixed(0)}).`);
    }
    if ((action === "Shop for cap room" || action === "Release or add to a deal") && p.salary && years) {
      // Rulebook: cap hit x seasons left (at most 3) x 0.25.
      why.push(`A buyout instead would cost about $${(p.salary * Math.min(3, years) * 0.25).toFixed(2)}M in total.`);
    }
    return { ...c, action, why };
  });
}

// How well each team fits as a trade partner: where I am strong and they are weak, and the reverse.
export function partners(ctx) {
  const { league, me } = ctx;
  const mine = league.evaluate(me);
  const myRoster = league.rosters[me];

  return Object.keys(league.rosters).filter(code => code !== me).map(code => {
    const theirs = league.evaluate(code);
    // "Strong" means more likely than not to win the category against an average team.
    const match = (a, b) => CATS
      .map(c => ({ label: c.label, key: c.key,
        fit: c.weight * Math.max(0, a.byCat[c.key] - 0.5) * Math.max(0, 0.5 - b.byCat[c.key]) }))
      .filter(m => m.fit > 0.002)
      .sort((x, y) => y.fit - x.fit);
    const iHelp = match(mine, theirs), theyHelp = match(theirs, mine);
    const total = list => 100 * list.reduce((s, m) => s + m.fit, 0);

    // Players who add more to the new team than the old one loses.
    const movable = (from, to, fromBase, toBase) => league.rosters[from].filter(p => p.wk)
      .map(p => {
        const gain = league.after(to, [], [p]).points - toBase.points;
        const loss = fromBase.points - league.after(from, [p]).points;
        return { player: p, gain, loss, worth: assetValue(asPlayer(p), ctx.model) };
      })
      .filter(x => x.gain >= 0.1)
      .sort((x, y) => (y.gain - y.loss) - (x.gain - x.loss))
      .slice(0, 3);

    return {
      code, iHelp, theyHelp,
      offer: total(iHelp), need: total(theyHelp),
      send: myRoster.length ? movable(me, code, mine, theirs) : [],
      ask: movable(code, me, theirs, mine),
    };
  });
}
