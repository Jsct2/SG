"""Reddit rules: thread title -> episode, spoiler-tag extraction, cleaning, anonymisation.

The title rules and labelling rules are copied unchanged from scripts/crawl_reddit.py and
research/real/build_dataset.py (v4, tag v4-final), so v5 differs from v4 only in where the data comes from.
"""
import hashlib
import html
import re

BOTS = {"AutoModerator", "AutoLovepon", "[deleted]", "Roboragi", "RemindMeBot", "B0tRank"}
REMOVED = {"[deleted]", "[removed]"}

NEW_STYLE = re.compile(r">!(.+?)!<", re.S)
OLD_STYLE = re.compile(r"\[([^\]]{0,60})\]\(\s*/s\s*\"(.+?)\"\s*\)", re.S)
LINK = re.compile(r"\[([^\]]*)\]\([^)]*\)")
URL = re.compile(r"https?://\S+")
QUOTE = re.compile(r"^\s*>(?!!).*$", re.M)
MENTION = re.compile(r"(?<!\w)(/?u/)([\w-]+)", re.I)


def overall_episode(rule, title, seasons):
    """Overall episode number for a thread title, or None when it is not an episode thread of this show."""
    t = title.replace("[Spoilers] ", "")
    m = re.search(r"Episode (\d+)", t)
    n = int(m.group(1)) if m else None
    start = lambda s: sum(seasons[: s - 1])
    if rule == "attack_on_titan" and n and "Shingeki" in t:
        if "Final Season Part 2" in t:
            return n if n >= 76 else 75 + n
        return n
    if rule == "demon_slayer_kimetsu_no_yaiba" and n and t.startswith("Kimetsu no Yaiba"):
        if "Movie" in t:
            return None
        return n + (33 if "Yuukaku" in t else 26 if "Mugen" in t else 0)
    if rule == "spy_x_family" and n and re.match(r"spy x family", t, re.I):
        return n + 25 if "Season 2" in t else n
    if rule == "kaguya_sama_love_is_war" and n and t.startswith("Kaguya-sama wa Kokurasetai"):
        return n + (24 if "Ultra Romantic" in t else 12 if "Kokurasetai?" in t else 0)
    if rule == "mob_psycho_100" and n and t.startswith("Mob Psycho 100 Season"):
        s = int(re.search(r"Season (\d+)", t).group(1))
        return n + {2: 12, 3: 25}.get(s, 0)
    if rule == "dr_stone" and n and t.startswith("Dr. Stone"):
        return n + (35 if "New World" in t else 24 if "Stone Wars" in t else 0)
    if rule == "my_hero_academia" and n and "Boku no Hero Academia" in t and "Memories" not in t:
        s = re.search(r"Season (\d+)", t)
        s = int(s.group(1)) if s else None
        if s == 3:
            return n if n >= 39 else 38 + n
        if s == 6:
            return n if n >= 100 else 113 + n
        if s in (4, 5, 7):
            return n + {4: 63, 5: 88, 7: 138}[s]
        return n if n > 13 else None
    if rule in ("better_call_saul", "stranger_things"):
        m = re.search(r"S0?(\d+)\s*E0?(\d+)", t)
        if not m:
            return None
        if rule == "better_call_saul" and "Post-Episode" not in t:
            return None
        return start(int(m.group(1))) + int(m.group(2))
    if rule == "arcane":
        m = re.search(r"Act (\d), Ep (\d)", t)
        if not m:
            return None
        act, ep = map(int, m.groups())
        return ep if ep > 3 or act == 1 else (act - 1) * 3 + ep
    return None


def select_threads(rows, rule, seasons, min_comments):
    """Busiest discussion thread per episode, as in v4: {episode: row}."""
    best = {}
    last = sum(seasons)
    for r in rows:
        if "discussion" not in (r.get("title") or "").lower():
            continue
        e = overall_episode(rule, r["title"], seasons)
        if not e or e > last or (r.get("num_comments") or 0) < min_comments:
            continue
        if e not in best or r["num_comments"] > best[e]["num_comments"]:
            best[e] = r
    return best


def spoiler_spans(body):
    """Text hidden with >!...!< or r/anime's older [label](/s "text"), in that order (as v4)."""
    return [m.group(1) for m in NEW_STYLE.finditer(body)] + [m.group(2) for m in OLD_STYLE.finditer(body)]


def clean(text):
    text = html.unescape(text)
    text = QUOTE.sub(" ", text)
    text = LINK.sub(r"\1", text)
    text = URL.sub(" ", text)
    text = re.sub(r"[*_~^#`]+", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def words(text):
    return len(re.findall(r"[\w']+", text))


def half(comment_id):
    """v4's fixed split of untagged comments: "model" (reserved, unused by v4) or "eval" (safe pool)."""
    return "model" if int(hashlib.md5(comment_id.encode()).hexdigest(), 16) % 2 == 0 else "eval"


def anonymize(text):
    """Replace u/ mentions with a stable per-handle placeholder (distinct handles stay distinct)."""
    def replace(match):
        tag = hashlib.sha256(match.group(2).lower().encode()).hexdigest()[:8]
        return f"{match.group(1)}anon{tag}"
    return MENTION.sub(replace, text)


def duplicate_key(text):
    """Same key as SpoilerCore.styleTokens: lowercase, NFKC, runs of letters, digits and apostrophes."""
    import unicodedata
    return " ".join(re.findall(r"(?:[^\W_]|')+", unicodedata.normalize("NFKC", text.lower())))
