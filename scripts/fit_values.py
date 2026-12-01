#!/usr/bin/env python3
"""Fit trade values to the league's own trade history.

Reads the private Fantrax trade export in the repo's top folder and writes only the fitted
weights to site/data/fantrax/asset-model.json. Needs numpy, and macOS (it runs site/*.js
with osascript so players are described exactly as the site describes them).

The idea: both sides of an accepted trade were worth about the same to the two managers.
Choose weights that make that as true as possible across all trades, without straying far
from sensible starting guesses (there are too few trades to learn everything from scratch).
"""
import csv
import json
import pathlib
import re
import subprocess
import sys
import tempfile

import numpy as np

import nst  # for its name matching

ROOT = pathlib.Path(__file__).resolve().parent.parent
SITE = ROOT / "site"
OUT = SITE / "data" / "fantrax" / "asset-model.json"


def newest(pattern):
    found = sorted(ROOT.glob(pattern), key=lambda p: p.stat().st_mtime)
    if not found:
        sys.exit(f"no file matching {pattern} in {ROOT}")
    return found[-1]


def players_from_site():
    """Run the site's own code to describe every player."""
    meta = json.loads((SITE / "data" / "meta.json").read_text())
    stats = [(SITE / "data" / f"stats-{s}.json").read_text() for s in meta["seasons"]]
    code = "\n".join((SITE / f).read_text() for f in ["fantrax.js", "value.js", "matchup.js", "assets.js"])
    code = re.sub(r"^import [\s\S]*?;$", "", code, flags=re.M)
    code = re.sub(r"^export ", "", code, flags=re.M)
    text = (SITE / "data" / "fantrax" / "players.csv").read_text(encoding="utf-8-sig")
    now, before = (stats + [stats[0]])[:2]
    run = (f"(function(){{\n{code}\n"
           f"const list = addProduction(readPlayers({json.dumps(text)}), {now}, {before});\n"
           "return JSON.stringify(list.map(p => ({name: p.name, team: p.team, pos: p.pos, x: valueInputs(p)})));\n})();")
    with tempfile.NamedTemporaryFile("w", suffix=".js") as f:
        f.write(run)
        f.flush()
        out = subprocess.run(["osascript", "-l", "JavaScript", f.name], capture_output=True, text=True)
    if out.returncode:
        sys.exit(out.stderr)
    return json.loads(out.stdout)


def read_trades(players):
    match = nst.matcher(players)
    rows = list(csv.reader(newest("*Transaction-History-Trade*.csv").open(encoding="utf-8-sig")))[1:]
    trades = {}
    for name, team, position, src, dst, date, _ in rows:
        key = (date, frozenset((src, dst)))
        pick = re.match(r"(\d{4}) Draft Pick, Round (\d)(?: Pick (\d+))? ", name)
        if pick:
            year, rnd, slot = int(pick[1]), int(pick[2]), pick[3]
            asset = ("pick", year, rnd, int(slot) if slot else None)
        elif name.startswith("Salary Cap"):
            asset = ("cap", int(re.sub(r"\D", "", name)) / 1e6)
        else:
            p = match({"Player": name, "Team": team, "Position": position.replace("C,W", "C")})
            asset = ("player", p["x"]) if p else ("unknown", name)
        trades.setdefault(key, {}).setdefault(dst, []).append(asset)
    good, skipped = [], 0
    for sides in trades.values():
        assets = [a for s in sides.values() for a in s]
        if len(sides) != 2 or any(a[0] == "unknown" for a in assets):
            skipped += 1
            continue
        good.append(list(sides.values()))
    return good, skipped


# Player weights (as in playerValue in site/assets.js), then log values of rounds 2-5, the effect of
# a known draft position, the log discount per later year, log value of $1M of cap space, and the
# package exponent. Each has a starting guess and how far the trades may reasonably move it.
PARAMS = {
    #            guess            spread
    "scale":    (np.log(250),     0.4),
    "curve":    (2.0,             0.5),
    "promise":  (0.55,            0.08),
    "youth":    (0.35,            0.25),
    "over30":   (-0.45,           0.25),
    "salary":   (-0.03,           0.03),
    "goalie":   (-0.2,            0.25),
    "star":     (0.8,             0.12),
    "r2":       (np.log(35),      0.35),
    "r3":       (np.log(15),      0.4),
    "r4":       (np.log(8),       0.4),
    "r5":       (np.log(4),       0.5),
    "slot":     (0.5,             0.2),
    "year":     (-0.1,            0.08),
    "cap":      (np.log(9),       0.35),
    "k":        (0.35,            0.25),
}
NAMES = list(PARAMS)
PRIOR = np.array([v[0] for v in PARAMS.values()])
SPREAD = np.array([v[1] for v in PARAMS.values()])
AT = {name: i for i, name in enumerate(NAMES)}
ROUNDS = slice(AT["r2"], AT["r5"] + 1)
INPUTS = ["proven", "rostered", "youth", "over30", "salary", "goalie"]
R1 = np.log(100)
STRENGTH = 0.25  # how hard to hold to the guesses; chosen by cross-validation


def prepare(trades):
    """Flatten trades into arrays: one row per asset."""
    side, kind, x, rnd, slot, later, cap = [], [], [], [], [], [], []
    for t, sides in enumerate(trades):
        for s, assets in enumerate(sides):
            for a in assets:
                side.append(2 * t + s)
                kind.append({"player": 0, "pick": 1, "cap": 2}[a[0]])
                x.append([a[1][n] for n in INPUTS] if a[0] == "player" else [0] * len(INPUTS))
                rnd.append(a[2] - 1 if a[0] == "pick" else 0)
                # +1 is the first pick of a round, -1 the last; unknown slots are average.
                slot.append((12.5 - a[3]) / 11.5 if a[0] == "pick" and a[3] else 0)
                later.append(max(0, a[1] - 2027) if a[0] == "pick" else 0)
                cap.append(a[1] if a[0] == "cap" else 1)
    return tuple(map(np.array, (side, kind, x, rnd, slot, later, cap))) + (2 * len(trades),)


def player_logs(theta, x):
    proven, rostered, youth, over30, salary, goalie = x.T
    w = {n: theta[i] for n, i in AT.items()}
    quality = np.maximum(proven, w["promise"] * rostered * np.minimum(1, youth * 2))
    return (w["scale"] + w["curve"] * np.log(quality + 0.12) + w["star"] * np.maximum(0, proven - 0.6) / 0.3
            + w["youth"] * youth + w["over30"] * over30 + w["salary"] * salary + w["goalie"] * goalie)


def gaps(theta, data):
    """log(value of one side) - log(value of the other), per trade."""
    side, kind, x, rnd, slot, later, cap, sides = data
    rounds = np.concatenate(([R1], theta[ROUNDS]))
    k = 1 + theta[AT["k"]]
    logv = np.where(
        kind == 0, player_logs(theta, x),
        np.where(kind == 1, rounds[rnd] + theta[AT["slot"]] * slot + theta[AT["year"]] * later,
                 theta[AT["cap"]] + np.log(cap)))
    logs = np.log(np.bincount(side, weights=np.exp(k * logv), minlength=sides)) / k
    return logs[0::2] - logs[1::2]


def loss(theta, data, strength):
    r = np.abs(gaps(theta, data))
    huber = np.where(r < 0.7, 0.5 * r * r, 0.7 * (r - 0.35))  # lopsided trades count less
    return huber.sum() + strength * 0.5 * (((theta - PRIOR) / SPREAD) ** 2).sum()


def constrain(theta):
    """Things the trades are too few to be trusted on."""
    above = R1
    for i in range(ROUNDS.start, ROUNDS.stop):  # each later round is clearly worth less
        theta[i] = min(theta[i], above - 0.35)
        above = theta[i]
    theta[AT["curve"]] = max(theta[AT["curve"]], 1.0)
    theta[AT["promise"]] = np.clip(theta[AT["promise"]], 0.2, 0.85)
    theta[AT["youth"]] = max(theta[AT["youth"]], 0)
    theta[AT["over30"]] = min(theta[AT["over30"]], 0)
    theta[AT["salary"]] = min(theta[AT["salary"]], 0)
    theta[AT["year"]] = min(theta[AT["year"]], -0.03)  # a pick further off is never worth more
    theta[AT["k"]] = np.clip(theta[AT["k"]], 0, 0.8)


def fit(data, strength, steps=1500):
    theta, m, v = PRIOR.copy(), np.zeros_like(PRIOR), np.zeros_like(PRIOR)
    eye = np.eye(len(theta)) * 1e-5
    for step in range(1, steps + 1):
        grad = np.array([(loss(theta + e, data, strength) - loss(theta - e, data, strength)) / 2e-5 for e in eye])
        m, v = 0.9 * m + 0.1 * grad, 0.99 * v + 0.01 * grad * grad
        rate = 0.03 * (1 - step / (steps + 1))
        theta -= rate * (m / (1 - 0.9 ** step)) / (np.sqrt(v / (1 - 0.99 ** step)) + 1e-8)
        constrain(theta)
    return theta


def cross_validate(trades, strength, folds=10):
    """Each trade's gap under weights fitted without it."""
    order = np.random.default_rng(1).permutation(len(trades))
    out = []
    for f in range(folds):
        held = set(order[f::folds].tolist())
        theta = fit(prepare([t for i, t in enumerate(trades) if i not in held]), strength, 600)
        out += gaps(theta, prepare([trades[i] for i in sorted(held)])).tolist()
    return np.abs(np.array(out))


def main():
    players = players_from_site()
    trades, skipped = read_trades(players)
    print(f"{len(trades)} trades used, {skipped} skipped")
    data = prepare(trades)

    held = cross_validate(trades, STRENGTH)
    theta = fit(prepare(trades), STRENGTH)

    # Yardsticks: every asset worth the same, and the starting guesses with no fitting.
    counts = np.abs([np.log(len(a) / len(b)) for a, b in trades])
    data = prepare(trades)
    for label, r in (("count assets", counts), ("starting guesses", np.abs(gaps(PRIOR, data))),
                     ("fitted, in sample", np.abs(gaps(theta, data))), ("fitted, held out", held)):
        print(f"{label:20} median {np.median(r):.3f}  mean {r.mean():.3f}  within 25%: {np.mean(r < np.log(1.25)):.0%}")
    for name, value, prior in zip(NAMES, theta, PRIOR):
        print(f"  {name:8} {value:7.3f}   (guess {prior:.3f})")

    w = {n: float(theta[i]) for n, i in AT.items()}
    model = {
        "player": {n: round(w[n], 4) for n in NAMES[:AT["r2"]]},
        "rounds": [100.0] + [round(float(np.exp(v)), 2) for v in theta[ROUNDS]],
        "slotEffect": round(w["slot"], 4),
        "perYearLater": round(float(np.exp(w["year"])), 3),
        "perCapMillion": round(float(np.exp(w["cap"])), 2),
        "packageExponent": round(1 + w["k"], 3),
        "fit": {
            "trades": len(trades),
            "typicalGap": round(float(np.exp(np.median(held)) - 1), 3),
            "typicalGapByCount": round(float(np.exp(np.median(counts)) - 1), 3),
        },
    }
    OUT.write_text(json.dumps(model, indent=1) + "\n")
    print(f"wrote {OUT.relative_to(ROOT)}: {json.dumps(model['fit'])}")


if __name__ == "__main__":
    main()
