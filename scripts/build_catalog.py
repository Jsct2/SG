"""Build extension/episode_catalog.json: per-episode plot text, season lengths and nickname lists per show.

Sources, merged by overall episode number:
  * Reddit episode summaries: data/archive (1)/matching/handlabeled_only/summaries.json. When that file is
    missing, the Reddit text already stored in the current catalog is reused, so the catalog can be rebuilt
    without the raw dataset.
  * Wikipedia episode summaries: sources/wikipedia_episode_summaries.json (scripts/fetch_wikipedia_summaries.py).
  * Nicknames: sources/aliases.json.

Usage: python scripts/build_catalog.py
"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REDDIT = ROOT / "data" / "archive (1)" / "matching" / "handlabeled_only" / "summaries.json"
WIKIPEDIA = ROOT / "sources" / "wikipedia_episode_summaries.json"
ALIASES = ROOT / "sources" / "aliases.json"
OUTPUT = ROOT / "extension" / "episode_catalog.json"

SHOW_ALIASES = {
    "friends": ["howyoudoin", "friends tv show", "tt0108778", "六人行", "老友記"],
    "attack_on_titan": ["aot", "shingeki no kyojin"],
    "better_call_saul": ["bcs"],
    "demon_slayer_kimetsu_no_yaiba": ["demon slayer", "kimetsu no yaiba"],
    "game_of_thrones": ["got", "asoiaf"],
    "kaguya_sama_love_is_war": ["kaguya-sama", "kaguya sama"],
    "legend_of_korra": ["korra"],
    "mob_psycho_100": ["mob psycho"],
    "my_hero_academia": ["mha", "bnha", "boku no hero academia"],
    "spy_x_family": ["spy family"],
}

NAMES = {
    "friends": "Friends",
    "arcane": "Arcane",
    "attack_on_titan": "Attack on Titan",
    "better_call_saul": "Better Call Saul",
    "breaking_bad": "Breaking Bad",
    "demon_slayer_kimetsu_no_yaiba": "Demon Slayer: Kimetsu no Yaiba",
    "dr_stone": "Dr. Stone",
    "game_of_thrones": "Game of Thrones",
    "kaguya_sama_love_is_war": "Kaguya-sama: Love Is War",
    "legend_of_korra": "The Legend of Korra",
    "mob_psycho_100": "Mob Psycho 100",
    "my_hero_academia": "My Hero Academia",
    "spy_x_family": "Spy x Family",
    "stranger_things": "Stranger Things",
}

# Season lengths for shows without Wikipedia season data (used to turn "S2E5" into an overall number).
SEASONS = {
    "arcane": [9, 9],
    "dr_stone": [24, 11, 22],
    "kaguya_sama_love_is_war": [12, 12, 13],
    "legend_of_korra": [12, 14, 13, 13],
    "mob_psycho_100": [12, 13, 12],
    "spy_x_family": [25, 12],
}


def load_reddit():
    if REDDIT.exists():
        rows = json.loads(REDDIT.read_text(encoding="utf-8"))
        out = {}
        for slug, episode, summary in rows: out.setdefault(slug, {})[int(episode)] = summary
        return out, REDDIT.relative_to(ROOT).as_posix()
    if not OUTPUT.exists(): raise SystemExit(f"Neither {REDDIT} nor an existing catalog was found.")
    old = json.loads(OUTPUT.read_text(encoding="utf-8"))["shows"]
    out = {}
    for slug, show in old.items():
        for e in show["episodes"]:
            text = e.get("texts", {}).get("reddit") if "texts" in e else e.get("summary")
            if text: out.setdefault(slug, {})[e["number"]] = text
    return out, "existing catalog (raw Reddit dataset not present)"


def wiki_complete(show):
    numbers = [e["number"] for e in (show or {}).get("episodes", [])]
    return bool(numbers) and numbers == list(range(1, len(numbers) + 1))


def main():
    reddit, reddit_source = load_reddit()
    wiki = json.loads(WIKIPEDIA.read_text(encoding="utf-8"))["shows"] if WIKIPEDIA.exists() else {}
    nicknames = {k: v for k, v in json.loads(ALIASES.read_text(encoding="utf-8")).items() if not k.startswith("_")} if ALIASES.exists() else {}
    shows = {}
    for slug in sorted(set(reddit) | set(wiki)):
        episodes = {}
        for e in wiki.get(slug, {}).get("episodes", []):
            episodes[e["number"]] = {"number": e["number"], "title": e.get("title", ""), "texts": {"wikipedia": e["summary"]}}
        for number, text in reddit.get(slug, {}).items():
            episodes.setdefault(number, {"number": number, "texts": {}})["texts"]["reddit"] = text
        wiki_seasons = {}
        for e in wiki.get(slug, {}).get("episodes", []):
            if "season" in e: wiki_seasons[e["season"]] = wiki_seasons.get(e["season"], 0) + 1
        shows[slug] = {
            "title": NAMES.get(slug, slug.replace("_", " ").title()),
            "aliases": sorted({slug.replace("_", " "), slug.replace("_", ""), *SHOW_ALIASES.get(slug, [])}),
            # Wikipedia season sizes only when its episode list has no gaps; otherwise the table above.
            "seasons": SEASONS.get(slug) if slug in SEASONS or not wiki_complete(wiki.get(slug)) else [wiki_seasons[s] for s in sorted(wiki_seasons)],
            "nicknames": nicknames.get(slug, {}),
            "episodes": [episodes[n] for n in sorted(episodes)],
        }
    catalog = {
        "version": 2,
        "sources": {"reddit": reddit_source,
                    "wikipedia": "English Wikipedia season articles, CC BY-SA 4.0; pages listed in sources/wikipedia_episode_summaries.json"},
        "shows": shows,
    }
    OUTPUT.write_text(json.dumps(catalog, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    for slug, show in shows.items():
        n = [e["number"] for e in show["episodes"]]
        both = sum(len(e["texts"]) == 2 for e in show["episodes"])
        print(f"  {slug:32s} {len(n):3d} episodes ({n[0]}-{n[-1]}), {both:3d} with both sources, seasons {show['seasons']}")
    print(f"Wrote {OUTPUT.relative_to(ROOT)}: {len(shows)} works, {sum(len(s['episodes']) for s in shows.values())} episodes")


if __name__ == "__main__":
    main()
