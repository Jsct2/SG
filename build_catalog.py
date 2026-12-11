"""Build the compact, extension-ready episode summary catalog."""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / "data" / "archive (1)" / "matching" / "handlabeled_only" / "summaries.json"
OUTPUT = ROOT / "episode_catalog.json"

ALIASES = {
    "attack_on_titan": ["aot", "shingeki no kyojin"],
    "better_call_saul": ["bcs"],
    "demon_slayer_kimetsu_no_yaiba": ["demon slayer", "kimetsu no yaiba"],
    "game_of_thrones": ["got"],
    "kaguya_sama_love_is_war": ["kaguya-sama", "kaguya sama"],
    "legend_of_korra": ["korra"],
    "mob_psycho_100": ["mob psycho"],
    "my_hero_academia": ["mha", "bnha", "boku no hero academia"],
    "spy_x_family": ["spy family"],
}

NAMES = {
    "attack_on_titan": "Attack on Titan",
    "better_call_saul": "Better Call Saul",
    "demon_slayer_kimetsu_no_yaiba": "Demon Slayer: Kimetsu no Yaiba",
    "game_of_thrones": "Game of Thrones",
    "kaguya_sama_love_is_war": "Kaguya-sama: Love Is War",
    "legend_of_korra": "The Legend of Korra",
    "mob_psycho_100": "Mob Psycho 100",
    "my_hero_academia": "My Hero Academia",
    "spy_x_family": "Spy x Family",
    "stranger_things": "Stranger Things",
    "breaking_bad": "Breaking Bad",
    "dr_stone": "Dr. Stone",
}

def main():
    rows = json.loads(SOURCE.read_text(encoding="utf-8"))
    shows = {}
    for slug, episode, summary in rows:
        show = shows.setdefault(slug, {
            "title": NAMES.get(slug, slug.replace("_", " ").title()),
            "aliases": [slug.replace("_", " "), slug.replace("_", ""), *ALIASES.get(slug, [])],
            "episodes": [],
        })
        show["episodes"].append({"number": int(episode), "summary": summary})
    for show in shows.values():
        show["episodes"].sort(key=lambda item: item["number"])
    catalog = {"version": 1, "shows": shows}
    OUTPUT.write_text(json.dumps(catalog, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Wrote {OUTPUT.name}: {len(shows)} works, {sum(len(s['episodes']) for s in shows.values())} episodes")

if __name__ == "__main__":
    main()
