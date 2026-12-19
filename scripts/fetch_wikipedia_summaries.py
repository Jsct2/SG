"""Download per-episode plot summaries from English Wikipedia season articles.

The Reddit summary dataset covers only part of several shows (for example Breaking Bad from
episode 42), so a viewer early in those shows has no past or future text to compare against.
This script fills the gaps from Wikipedia's episode tables.

Output: sources/wikipedia_episode_summaries.json
Text is from Wikipedia, licensed CC BY-SA 4.0; the output records each source page for attribution.

Usage: python scripts/fetch_wikipedia_summaries.py [--only show,show]   (--only refreshes some shows, keeps the rest)
"""
import json, re, time, urllib.error, urllib.parse, urllib.request
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "sources" / "wikipedia_episode_summaries.json"
API = "https://en.wikipedia.org/w/api.php"
USER_AGENT = "SpoilerGuard-course-project/0.2 (educational research)"

PAGES = {
    "friends": [f"Friends season {n}" for n in range(1, 11)],
    "breaking_bad": [f"Breaking Bad season {n}" for n in range(1, 6)],
    "better_call_saul": [f"Better Call Saul season {n}" for n in range(1, 7)],
    "game_of_thrones": [f"Game of Thrones season {n}" for n in range(1, 9)],
    "stranger_things": [f"Stranger Things season {n}" for n in range(1, 6)],
    "attack_on_titan": [f"Attack on Titan season {n}" for n in range(1, 5)],
    "my_hero_academia": [f"My Hero Academia season {n}" for n in range(1, 8)],
    "demon_slayer_kimetsu_no_yaiba": ["Demon Slayer: Kimetsu no Yaiba season 1",
                                      "Demon Slayer: Kimetsu no Yaiba – Mugen Train Arc",
                                      "Demon Slayer: Kimetsu no Yaiba – Swordsmith Village Arc",
                                      "Demon Slayer: Kimetsu no Yaiba – Hashira Training Arc"],
    "mob_psycho_100": ["List of Mob Psycho 100 episodes"],
    "spy_x_family": ["Spy × Family season 1", "Spy × Family season 2"],
    "dr_stone": ["Dr. Stone season 1", "Dr. Stone season 2"],
    "kaguya_sama_love_is_war": ["Kaguya-sama: Love Is War season 1"],
}


class EpisodeTable(HTMLParser):
    """Collect (overall number, title, description) from Wikipedia's wikiepisodetable markup."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.episodes = []
        self.table_depth = 0          # nesting depth inside a wikiepisodetable
        self.row = None               # current vevent row
        self.cell = None              # text buffer for the current cell
        self.cell_class = ""
        self.cell_depth = 0
        self.skip = 0                 # inside <sup>, <style>: references and CSS

    def handle_starttag(self, tag, attrs):
        cls = dict(attrs).get("class") or ""
        if tag == "table":
            if self.table_depth or "wikiepisodetable" in cls: self.table_depth += 1
            return
        if not self.table_depth: return
        if tag in ("sup", "style"): self.skip += 1
        if tag == "tr" and "vevent" in cls:
            self.row = {"cells": [], "title": "", "summary": ""}
            self.episodes.append(self.row)
        elif tag in ("td", "th"):
            if self.cell is None:
                self.cell, self.cell_class, self.cell_depth = [], cls, 1
            else:
                self.cell_depth += 1
        elif tag == "br" and self.cell is not None:
            self.cell.append(" ")

    def handle_endtag(self, tag):
        if tag == "table" and self.table_depth:
            self.table_depth -= 1
            return
        if not self.table_depth: return
        if tag in ("sup", "style") and self.skip: self.skip -= 1
        if tag in ("td", "th") and self.cell is not None:
            self.cell_depth -= 1
            if self.cell_depth: return
            text = re.sub(r"\s+", " ", "".join(self.cell)).strip()
            if self.row is not None:
                if "description" in self.cell_class: self.row["summary"] = text
                elif "summary" in self.cell_class: self.row["title"] = text.strip('"“”')
                else: self.row["cells"].append(text)
            self.cell = None

    def handle_data(self, data):
        if self.cell is not None and not self.skip: self.cell.append(data)


def fetch(title):
    query = urllib.parse.urlencode({"action": "parse", "page": title, "prop": "text|revid",
                                    "format": "json", "formatversion": 2, "redirects": 1})
    request = urllib.request.Request(f"{API}?{query}", headers={"User-Agent": USER_AGENT})
    for attempt in range(6):
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                data = json.load(response)
            break
        except urllib.error.HTTPError as error:
            if error.code != 429 or attempt == 5: raise
            wait = int(error.headers.get("Retry-After") or 0) or 10 * 2 ** attempt
            print(f"  rate limited; waiting {wait}s", flush=True)
            time.sleep(wait)
    if "error" in data: raise RuntimeError(f"{title}: {data['error'].get('info')}")
    return data["parse"]


# Friends has pairs of numbered rows sharing one description. These sentence starts
# split the combined recaps at approximate part boundaries in the cited revisions.
# Stop on source changes instead of silently shifting all subsequent episode numbers.
FRIENDS_PART_TWO = {
    17: "Part 2:", 37: "Rachel and Monica compete", 97: "Later, Ross and Monica",
    121: "In Vegas, Ross and Rachel", 137: "Ross attempts to spice",
    146: "Richard, appearing", 170: "Joey is relieved", 194: "After a prolonged labor",
    218: "Monica and Mike play", 236: "Ross and Phoebe race",
}


def friends_rows(rows):
    numbered = []
    for row in rows:
        if row["cells"]:
            numbered.append(row)
        elif row["summary"]:
            first, second = numbered[-2:]
            start = FRIENDS_PART_TWO[int(second["cells"][0])]
            left, sep, right = row["summary"].partition(start)
            if not sep or not left or first["summary"] or second["summary"]:
                raise ValueError(f"Review Friends two-part recap at {second['cells'][0]}")
            first["summary"] = left.strip()
            second["summary"] = sep + right
            second["title"] = first["title"] + " (Part 2)"
            first["title"] += " (Part 1)"
    return numbered


def main():
    import sys
    only = set(sys.argv[sys.argv.index("--only") + 1].split(",")) if "--only" in sys.argv else None
    shows = json.loads(OUTPUT.read_text(encoding="utf-8"))["shows"] if only and OUTPUT.exists() else {}
    for show, titles in PAGES.items():
        if only and show not in only: continue
        episodes, sources = {}, []
        for season, title in enumerate(titles, 1):
            cache = ROOT / "data" / "friends" / f"season{season}.json"
            if show == "friends" and cache.exists() and "--cached" in sys.argv:
                page = json.loads(cache.read_text(encoding="utf-8"))
            else:
                page = fetch(title)
                time.sleep(2)
            sources.append({"title": page["title"], "revision": page.get("revid"),
                            "url": "https://en.wikipedia.org/wiki/" + urllib.parse.quote(page["title"].replace(" ", "_"))})
            parser = EpisodeTable(); parser.feed(page["text"])
            for row in friends_rows(parser.episodes) if show == "friends" else parser.episodes:
                number = next((int(m.group()) for c in row["cells"][:1] for m in [re.match(r"\d+", c)] if m), None)
                if number is None or not row["summary"]: continue      # specials without an overall number, empty rows
                episodes.setdefault(number, {"number": number, "season": season, "title": row["title"], "summary": row["summary"]})
        ordered = [episodes[n] for n in sorted(episodes)]
        if show == "friends" and sorted(episodes) != list(range(1, 237)):
            raise ValueError("Incomplete Friends episode table")
        shows[show] = {"sources": sources, "episodes": ordered}
        numbers = [e["number"] for e in ordered]
        print(f"{show:32s} {len(ordered):3d} episodes ({numbers[0]}-{numbers[-1]})" if ordered else f"{show}: none")
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(json.dumps({"license": "CC BY-SA 4.0, text from English Wikipedia; see sources per show",
                                  "shows": shows}, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"Wrote {OUTPUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
