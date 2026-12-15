"""Minimal client for the Arctic Shift Reddit archive (https://arctic-shift.photon-reddit.com), with retries."""
import json, time, urllib.error, urllib.parse, urllib.request

BASE = "https://arctic-shift.photon-reddit.com/api/"
HEADERS = {"User-Agent": "SpoilerGuard-course-project/0.3 (educational research)"}


def get(path, pause=1.5, **query):
    url = BASE + path + "?" + urllib.parse.urlencode({k: v for k, v in query.items() if v is not None})
    for attempt in range(6):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=HEADERS), timeout=120) as response:
                data = json.load(response)
            time.sleep(pause)
            return data
        except urllib.error.HTTPError as error:
            # 422 is the archive's "Timeout. Maybe slow down a bit": back off and retry like a rate limit.
            if error.code in (422, 429, 500, 502, 503, 504) and attempt < 5:
                time.sleep(int(error.headers.get("Retry-After") or 0) or 8 * (attempt + 1))
                continue
            raise RuntimeError(f"{error.code} for {url}") from error
        except (urllib.error.URLError, TimeoutError):
            if attempt == 5: raise
            time.sleep(8 * (attempt + 1))


def search_posts(subreddit, title, after, before, author=None):
    """All posts in [after, before) whose title matches, oldest first."""
    out, cursor = [], after
    while True:
        rows = get("posts/search", subreddit=subreddit, title=title, author=author, after=cursor, before=before,
                   limit=100, sort="asc", fields="id,title,num_comments,created_utc,author").get("data", [])
        out += rows
        if len(rows) < 100: return out
        cursor = rows[-1]["created_utc"] + 1


def comment_tree(post_id, limit=600):
    """Flattened comments of one thread (top-level first, as the archive orders them)."""
    tree = get("comments/tree", link_id="t3_" + post_id, limit=limit).get("data", [])
    out = []
    def walk(nodes):
        for node in nodes:
            d = node.get("data", node)
            if d.get("body"): out.append(d)
            replies = d.get("replies")
            if isinstance(replies, dict): walk(replies.get("data", {}).get("children", []))
    walk(tree)
    return out


# ---------------------------------------------------------------- PullPush (thread search; Arctic Shift times out on r/anime)
PULLPUSH = "https://api.pullpush.io/reddit/search/"


def pullpush_posts(subreddit, title, after, before, author=None, pause=2.0):
    """All submissions with `title` in [after, before) (epoch seconds), oldest first."""
    out, cursor = [], int(after)
    while True:
        query = {"subreddit": subreddit, "title": title, "author": author, "after": cursor, "before": int(before),
                 "size": 100, "sort": "asc", "sort_type": "created_utc"}
        url = PULLPUSH + "submission/?" + urllib.parse.urlencode({k: v for k, v in query.items() if v is not None})
        for attempt in range(6):
            try:
                with urllib.request.urlopen(urllib.request.Request(url, headers=HEADERS), timeout=120) as response:
                    rows = json.load(response).get("data") or []
                break
            except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError):
                if attempt == 5: raise
                time.sleep(10 * (attempt + 1))
        time.sleep(pause)
        out += [{k: r.get(k) for k in ("id", "title", "num_comments", "created_utc", "author")} for r in rows]
        if len(rows) < 100: return out
        cursor = int(rows[-1]["created_utc"]) + 1
