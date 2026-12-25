"""Step 1: download each configured Wikipedia page at its pinned revision.

    python pipeline/01_fetch_summaries.py [--offline] [--only show,show]

Writes cache/raw/wikipedia/<show>/<revision>.json: the MediaWiki `action=parse` HTML plus page title,
revision and fetch time. Files already present are reused (the cache), so reruns resume. With --offline
nothing is downloaded and a missing page is an error.
"""
import argparse
import json
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

from common import RAW, config, now, write_json

API = "https://en.wikipedia.org/w/api.php"
HEADERS = {"User-Agent": "course-research-client/1.0 (educational research)"}


def fetch(revision):
    query = urllib.parse.urlencode({"action": "parse", "oldid": revision, "prop": "text|revid",
                                    "format": "json", "formatversion": 2})
    request = urllib.request.Request(f"{API}?{query}", headers=HEADERS)
    for attempt in range(6):
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                data = json.load(response)
            break
        except urllib.error.HTTPError as error:
            if error.code != 429 or attempt == 5:
                raise
            wait = int(error.headers.get("Retry-After") or 0) or 10 * 2 ** attempt
            print(f"  rate limited; waiting {wait}s", flush=True)
            time.sleep(wait)
    if "error" in data:
        raise RuntimeError(f"revision {revision}: {data['error'].get('info')}")
    page = data["parse"]
    if page.get("revid") != revision:
        raise RuntimeError(f"Asked for revision {revision}, got {page.get('revid')}")
    return page


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--offline", action="store_true")
    ap.add_argument("--only", help="comma-separated show slugs")
    args = ap.parse_args()
    only = set(args.only.split(",")) if args.only else None
    missing, fetched = [], 0
    for show, entry in config()["shows"].items():
        if only and show not in only:
            continue
        for page in entry["wikipedia"]:
            path = RAW / "wikipedia" / show / f"{page['revision']}.json"
            if path.exists():
                continue
            if args.offline:
                missing.append(f"{show}: {page['title']} ({page['revision']})")
                continue
            parsed = fetch(page["revision"])
            write_json(path, {"requested_title": page["title"], "title": parsed["title"], "revision": parsed["revid"],
                              "url": f"https://en.wikipedia.org/w/index.php?oldid={parsed['revid']}",
                              "fetched_at": now(), "license": "CC BY-SA 4.0", "html": parsed["text"]}, indent=None)
            fetched += 1
            print(f"  {show}: {parsed['title']} ({parsed['revid']})", flush=True)
            time.sleep(2)
    if missing:
        sys.exit("Offline, and these pages are not in cache/raw/wikipedia:\n  " + "\n  ".join(missing))
    print(f"Wikipedia: {fetched} pages downloaded, the rest reused from cache/raw/wikipedia")


if __name__ == "__main__":
    main()
