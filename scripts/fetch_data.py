#!/usr/bin/env python3
"""Pull NHL stats and schedule into site/data/. Standard library only.

The NHL needs no key. Natural Stat Trick (nst.py) is added when NST_KEY is set.
"""
import datetime as dt
import json
import pathlib
import sys
import time
import urllib.parse
import urllib.request

import nst

STATS = "https://api.nhle.com/stats/rest/en"
WEB = "https://api-web.nhle.com/v1"
OUT = pathlib.Path(__file__).resolve().parent.parent / "site" / "data"
PAGE = 100  # the stats API never returns more than this per request


def get_json(url, tries=4):
    req = urllib.request.Request(url, headers={"User-Agent": "nfhl-front-office"})
    for attempt in range(tries):
        try:
            with urllib.request.urlopen(req, timeout=40) as res:
                return json.load(res)
        except (OSError, ValueError) as err:
            if attempt == tries - 1:
                raise RuntimeError(f"failed to fetch {url}: {err}")
            time.sleep(2 ** attempt)


def report(path, season, id_field="playerId", **extra):
    """All rows of a stats report for one regular season."""
    rows, start = [], 0
    while True:
        params = {
            "cayenneExp": f"seasonId={season} and gameTypeId=2",
            "sort": json.dumps([{"property": id_field, "direction": "ASC"}]
                               + ([{"property": "gameId", "direction": "ASC"}] if extra else [])),
            "start": start,
            "limit": PAGE,
            **extra,
        }
        body = get_json(f"{STATS}/{path}?{urllib.parse.urlencode(params)}")
        rows += body["data"]
        start += PAGE
        if start >= body["total"]:
            break
    if len(rows) != body["total"]:
        raise RuntimeError(f"{path} {season}: got {len(rows)} rows, expected {body['total']}")
    return rows


def current_team(abbrevs):
    # Traded players come back as "MTL,NSH"; the last one is the current team.
    return (abbrevs or "").split(",")[-1]


def season_stats(season):
    summary = report("skater/summary", season)
    realtime = {r["playerId"]: r for r in report("skater/realtime", season)}
    faceoffs = {r["playerId"]: r for r in report("skater/faceoffwins", season)}
    hat_tricks = {}
    for game in report("skater/summary", season, isAggregate="false", isGame="true",
                       factCayenneExp="goals>=3"):
        hat_tricks[game["playerId"]] = hat_tricks.get(game["playerId"], 0) + 1

    skaters = []
    for s in summary:
        pid = s["playerId"]
        rt, fo = realtime.get(pid), faceoffs.get(pid)
        if rt is None or fo is None:
            raise RuntimeError(f"{season}: player {pid} missing from realtime or faceoff report")
        pos = s["positionCode"]
        skaters.append({
            "id": pid,
            "name": s["skaterFullName"],
            "team": current_team(s["teamAbbrevs"]),
            "pos": "W" if pos in ("L", "R") else pos,
            "gp": s["gamesPlayed"],
            "g": s["goals"],
            "a": s["assists"],
            "pim": s["penaltyMinutes"],
            "sog": s["shots"],
            "ppg": s["ppGoals"],
            "ppa": s["ppPoints"] - s["ppGoals"],
            "shp": s["shPoints"],
            "ht": hat_tricks.get(pid, 0),
            "hit": rt["hits"],
            "blk": rt["blockedShots"],
            "fow": fo["totalFaceoffWins"],
        })

    goalies = [{
        "id": g["playerId"],
        "name": g["goalieFullName"],
        "team": current_team(g["teamAbbrevs"]),
        "pos": "G",
        "gp": g["gamesPlayed"],
        "gs": g["gamesStarted"],
        "w": g["wins"],
        "sv": g["saves"],
        "sa": g["shotsAgainst"],
        "ga": g["goalsAgainst"],
        "toi": g["timeOnIce"],  # seconds
        "so": g["shutouts"],
    } for g in report("goalie/summary", season)]

    return {"season": season, "skaters": skaters, "goalies": goalies}


def schedule(first_day, last_day):
    """Regular-season games between two ISO dates, one API call per week."""
    games, day = {}, first_day
    while day and day <= last_day:
        body = get_json(f"{WEB}/schedule/{day}")
        for entry in body["gameWeek"]:
            for g in entry["games"]:
                if g["gameType"] == 2:
                    games[g["id"]] = {
                        "date": entry["date"],
                        "away": g["awayTeam"]["abbrev"],
                        "home": g["homeTeam"]["abbrev"],
                        "status": g["gameScheduleState"],  # OK, or postponed/cancelled
                    }
        day = body.get("nextStartDate")
    return sorted(games.values(), key=lambda g: (g["date"], g["home"]))


def write(name, payload):
    path = OUT / name
    path.write_text(json.dumps(payload, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    print(f"wrote {path.relative_to(OUT.parent.parent)} ({path.stat().st_size // 1024} KB)")


def main():
    today = dt.date.today()
    start_year = today.year if today.month >= 9 else today.year - 1
    current = int(f"{start_year}{start_year + 1}")
    previous = int(f"{start_year - 1}{start_year}")
    OUT.mkdir(parents=True, exist_ok=True)

    seasons, advanced = [], False
    for season in (current, previous):
        data = season_stats(season)
        print(f"{season}: {len(data['skaters'])} skaters, {len(data['goalies'])} goalies")
        if data["skaters"]:
            advanced = nst.add(data) or advanced
            write(f"stats-{season}.json", data)
            seasons.append(season)
    if previous not in seasons:
        raise RuntimeError("last season came back empty; not publishing")

    info = get_json(f"{WEB}/schedule/{start_year}-10-15")
    games = schedule(info["regularSeasonStartDate"], info["regularSeasonEndDate"])
    if not games:
        raise RuntimeError("schedule came back empty; not publishing")
    print(f"schedule: {len(games)} games")
    write("schedule.json", {"season": current, "games": games})

    write("meta.json", {
        "updated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "seasons": seasons,
        "nst": advanced,
    })


if __name__ == "__main__":
    try:
        main()
    except RuntimeError as err:
        sys.exit(str(err))
