"""Paths, config and small file helpers shared by the pipeline steps."""
import datetime as dt
import hashlib
import json
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CONFIG = ROOT / "config" / "shows.json"
ALIASES = ROOT / "sources" / "aliases.json"
RAW = ROOT / "cache" / "raw"      # untouched downloads (git-ignored)
CLEAN = ROOT / "cache" / "clean"  # tidy intermediate tables (git-ignored)
DATA = ROOT / "data"              # final training format (PA-2/PA-3 layout)
CATALOG = ROOT / "extension" / "episode_catalog.json"


def config():
    return json.loads(CONFIG.read_text(encoding="utf-8"))


def nicknames():
    data = json.loads(ALIASES.read_text(encoding="utf-8"))
    return {k: v for k, v in data.items() if not k.startswith("_")}


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def write_json(path, data, indent=1):
    _atomic(path, json.dumps(data, ensure_ascii=False, indent=indent) + "\n")


def read_jsonl(path):
    with Path(path).open(encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def write_jsonl(path, rows):
    _atomic(path, "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows))


def _atomic(path, text):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def sha256(path):
    h = hashlib.sha256()
    with Path(path).open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def now():
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat()


def rel(path):
    return Path(path).resolve().relative_to(ROOT).as_posix()


def season_episode(overall, seasons):
    """(season, episode within season) for an overall episode number, from config season sizes."""
    remaining = overall
    for season, size in enumerate(seasons, 1):
        if remaining <= size:
            return season, remaining
        remaining -= size
    raise ValueError(f"Episode {overall} is beyond the configured seasons {seasons}")
