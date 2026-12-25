"""Arctic Shift client (https://arctic-shift.photon-reddit.com): thread search and comment trees, with retries.

Same requests as v4's scripts/arctic_shift.py (tag v4-final), without the PullPush fallback.
"""
import json
import time
import urllib.error
import urllib.parse
import urllib.request

BASE = "https://arctic-shift.photon-reddit.com/api/"
HEADERS = {"User-Agent": "course-research-client/1.0 (educational research)"}


class Unavailable(RuntimeError):
    """The archive kept failing after all retries."""


def get(path, pause=1.5, **query):
    url = BASE + path + "?" + urllib.parse.urlencode({k: v for k, v in query.items() if v is not None})
    for attempt in range(6):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=HEADERS), timeout=120) as response:
                data = json.load(response)
            time.sleep(pause)
            return data
        except urllib.error.HTTPError as error:
            # 422 is the archive's "Timeout. Maybe slow down a bit"; 5xx are outages.
            if error.code in (422, 429, 500, 502, 503, 504) and attempt < 5:
                time.sleep(int(error.headers.get("Retry-After") or 0) or 8 * (attempt + 1))
                continue
            raise Unavailable(f"HTTP {error.code} for {url}") from error
        except (urllib.error.URLError, TimeoutError) as error:
            if attempt == 5:
                raise Unavailable(f"{error} for {url}") from error
            time.sleep(8 * (attempt + 1))


def search_posts(subreddit, title, after, before, author=None):
    """All posts in [after, before) whose title matches, oldest first."""
    out, cursor = [], after
    while True:
        rows = get("posts/search", subreddit=subreddit, title=title, author=author, after=cursor, before=before,
                   limit=100, sort="asc", fields="id,title,num_comments,created_utc,author").get("data") or []
        out += rows
        if len(rows) < 100:
            return out
        cursor = rows[-1]["created_utc"] + 1


def comment_tree(post_id, limit=1000):
    """Flattened comments of one thread (top-level first, as the archive orders them)."""
    tree = get("comments/tree", link_id="t3_" + post_id, limit=limit).get("data") or []
    out = []

    def walk(nodes):
        for node in nodes:
            d = node.get("data", node)
            if d.get("body"):
                out.append(d)
            replies = d.get("replies")
            if isinstance(replies, dict):
                walk(replies.get("data", {}).get("children", []))
    walk(tree)
    return out
