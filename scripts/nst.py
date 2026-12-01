"""Add Natural Stat Trick numbers to the NHL stats. Standard library only.

The key comes from the NST_KEY environment variable (a GitHub Actions secret) and is sent as a
header, so it never appears in a URL. Nothing here may print it.

Request budget: three pages per season, one at a time, no retries.
"""
import html.parser
import os
import re
import time
import unicodedata
import urllib.parse
import urllib.request

URL = "https://data.naturalstattrick.com/playerteams.php"
PAUSE = 3  # seconds between requests

# NST team codes that differ from the NHL's.
TEAMS = {"T.B": "TBL", "N.J": "NJD", "S.J": "SJS", "L.A": "LAK"}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    # Following a redirect would send the key header wherever it points.
    def redirect_request(self, *args):
        return None


class Tables(html.parser.HTMLParser):
    """Every table on the page as a list of rows of cell text."""

    def __init__(self):
        super().__init__()
        self.tables, self.row, self.cell = [], None, None

    def end_cell(self):
        if self.cell is not None and self.row is not None:
            self.row.append("".join(self.cell).replace("\xa0", " ").strip())
        self.cell = None

    def end_row(self):
        self.end_cell()
        if self.row and self.tables:
            self.tables[-1].append(self.row)
        self.row = None

    def handle_starttag(self, tag, attrs):
        if tag == "table":
            self.end_row()
            self.tables.append([])
        elif tag == "tr":
            self.end_row()
            self.row = []
        elif tag in ("td", "th"):
            self.end_cell()
            if self.row is None:
                self.row = []
            self.cell = []

    def handle_endtag(self, tag):
        if tag in ("td", "th"):
            self.end_cell()
        elif tag in ("tr", "thead", "tbody", "table"):
            self.end_row()

    def handle_data(self, data):
        if self.cell is not None:
            self.cell.append(data)


def table_rows(page, need):
    """Rows (as dicts) of the first table whose header has all the needed columns."""
    parser = Tables()
    parser.feed(page)
    parser.close()
    parser.end_row()
    seen = []
    for table in parser.tables:
        if not table:
            continue
        header = table[0]
        if all(c in header for c in need):
            return [dict(zip(header, r)) for r in table[1:] if len(r) == len(header)]
        seen.append(header[:40])
    raise RuntimeError(f"no table with columns {need}; headers found: {seen}")


def number(text):
    """'1,234.5' -> 1234.5, 'mm:ss' -> minutes, '-' or blank -> None."""
    text = (text or "").replace(",", "").strip()
    try:
        if ":" in text:
            minutes, seconds = text.split(":")
            return round(int(minutes) + int(seconds) / 60, 2)
        return float(text)
    except ValueError:
        return None


def plain(name):
    name = unicodedata.normalize("NFD", name)
    name = "".join(c for c in name if not unicodedata.combining(c))
    return " ".join(re.sub(r"[^a-z ]", "", name.lower()).split())


def matcher(players):
    """Returns a function: NST row -> the one NHL player it describes, or None."""
    by_name, by_last = {}, {}
    for p in players:
        name = plain(p["name"])
        by_name.setdefault(name, []).append(p)
        by_last.setdefault(name.partition(" ")[2], []).append(p)

    def match(row):
        name = plain(row["Player"])
        teams = {TEAMS.get(t.strip(), t.strip()) for t in row.get("Team", "").split(",")}
        found = by_name.get(name)
        if found is None:
            # Nicknames (Matt / Matthew): same last name, first initial and team.
            found = [p for p in by_last.get(name.partition(" ")[2], [])
                     if plain(p["name"])[:1] == name[:1] and p["team"] in teams]
        if len(found) > 1:
            found = [p for p in found if p["team"] in teams]
        if len(found) > 1 and row.get("Position"):
            defence = "D" in row["Position"]
            found = [p for p in found if (p["pos"] == "D") == defence]
        return found[0] if len(found) == 1 else None

    return match


def fetch(key, season, situation, kind):
    params = {
        "fromseason": season, "thruseason": season, "stype": 2, "sit": situation,
        "score": "all", "stdoi": kind, "rate": "n", "team": "ALL", "pos": "S", "loc": "B",
        "toi": 0, "gpfilt": "none", "fd": "", "td": "", "tgp": 410, "lines": "single",
        "draftteam": "ALL",
    }
    req = urllib.request.Request(f"{URL}?{urllib.parse.urlencode(params)}",
                                 headers={"nst-key": key, "User-Agent": "nfhl-front-office"})
    time.sleep(PAUSE)
    with urllib.request.build_opener(NoRedirect).open(req, timeout=90) as res:
        return res.read().decode("utf-8", "replace")


def skater_individual(row):
    return {"mins": number(row.get("TOI")), "ixg": number(row.get("ixG")), "icf": number(row.get("iCF"))}


def skater_on_ice(row):
    return {"xgf": number(row.get("xGF%")), "pdo": number(row.get("PDO"))}


def goalie(row):
    expected, allowed = number(row.get("xG Against")), number(row.get("Goals Against"))
    if expected is None or allowed is None:
        return {}
    return {"gsax": round(expected - allowed, 2)}


# (label, situation, NST view, columns required, which players, fields)
PAGES = [
    ("skaters", "all", "std", ["Player", "TOI", "ixG", "iCF"], "skaters", skater_individual),
    ("on-ice 5v5", "5v5", "oi", ["Player", "xGF%", "PDO"], "skaters", skater_on_ice),
    ("goalies", "all", "g", ["Player", "Goals Against", "xG Against"], "goalies", goalie),
]


def add(data):
    """Merge NST numbers into one season's stats. Returns True if anything was added.

    Never raises for a Natural Stat Trick problem: the site publishes without these columns.
    """
    key = os.environ.get("NST_KEY", "").strip()
    if not key:
        print("Natural Stat Trick: no NST_KEY, skipped")
        return False
    season, added = data["season"], False
    for label, situation, kind, need, group, fields in PAGES:
        if not data[group]:
            continue
        try:
            rows = table_rows(fetch(key, season, situation, kind), need)
        except (OSError, RuntimeError, ValueError) as err:
            # "::warning::" shows the message on the Actions run page.
            print(f"::warning::Natural Stat Trick {label} {season}: {str(err).replace(key, '***')}")
            continue
        match, matched = matcher(data[group]), 0
        for row in rows:
            player = match(row)
            if player is not None:
                player.update(fields(row))
                matched += 1
        print(f"Natural Stat Trick {label} {season}: matched {matched} of {len(rows)} rows")
        if matched:
            added = True
        else:
            print(f"::warning::Natural Stat Trick {label} {season}: no players matched")
    return added
