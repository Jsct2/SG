"""Parse episode tables (class "wikiepisodetable") from MediaWiki `action=parse` HTML.

Returns one (overall_number, title, summary) per episode. The text is Wikipedia's own: rows are only
grouped, never rewritten.

Row layouts handled:
  * one numbered row with its own description (most shows);
  * one numbered row followed by unnumbered rows for segment titles, with the description after them
    (Kaguya-sama, Spy x Family): titles are joined with " / " and the description goes to the numbered row;
  * two numbered rows sharing one description (Friends two-part episodes): the description is split at a
    sentence start pinned per episode in config/shows.json ("two_part_split"). A missing split point stops
    the run instead of shifting episode numbers.
"""
import re
from html.parser import HTMLParser


class EpisodeTable(HTMLParser):
    """Collect rows of every wikiepisodetable: number cells, title (class summary), description."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.rows = []
        self.table_depth = 0
        self.row = None
        self.cell = None
        self.cell_class = ""
        self.cell_depth = 0
        self.cell_is_header = False
        self.skip = 0  # inside <sup> or <style>: citations and CSS

    def handle_starttag(self, tag, attrs):
        cls = dict(attrs).get("class") or ""
        if tag == "table":
            if self.table_depth or "wikiepisodetable" in cls:
                self.table_depth += 1
            return
        if not self.table_depth:
            return
        if tag in ("sup", "style"):
            self.skip += 1
        if tag == "tr" and "vevent" in cls:
            self.row = {"cells": [], "header": None, "title": "", "summary": ""}
            self.rows.append(self.row)
        elif tag in ("td", "th"):
            if self.cell is None:
                self.cell, self.cell_class, self.cell_depth = [], cls, 1
                self.cell_is_header = tag == "th" and dict(attrs).get("scope") == "row"
            else:
                self.cell_depth += 1
        elif tag == "br" and self.cell is not None:
            self.cell.append(" ")

    def handle_endtag(self, tag):
        if tag == "table" and self.table_depth:
            self.table_depth -= 1
            return
        if not self.table_depth:
            return
        if tag in ("sup", "style") and self.skip:
            self.skip -= 1
        if tag in ("td", "th") and self.cell is not None:
            self.cell_depth -= 1
            if self.cell_depth:
                return
            text = re.sub(r"\s+", " ", "".join(self.cell)).strip()
            if self.row is not None:
                if "description" in self.cell_class:
                    self.row["summary"] = text
                elif "summary" in self.cell_class:
                    self.row["title"] = clean_title(text)
                else:
                    self.row["cells"].append(text)
                    if self.cell_is_header and self.row["header"] is None:
                        self.row["header"] = text
            self.cell = None

    def handle_data(self, data):
        if self.cell is not None and not self.skip:
            self.cell.append(data)


def clean_title(text):
    """English title only: drop transliteration and original-language notes, then outer quotes."""
    text = re.split(r"\s*(?:Transliteration|Original title|Original air title)\b", text)[0]
    return text.strip().strip('"“”').strip()


def number_of(row):
    """The overall episode number from the row header, or None. Recaps like "13.5" are not episodes."""
    match = re.fullmatch(r"\d+", row["header"]) if row["header"] else None
    return int(match.group()) if match else None


def episodes(html, two_part_split=None, skip_numbers=(), ignored=None):
    """[(number, title, summary)] in table order. Raises ValueError on rows it cannot place.

    Rows that are not episodes are skipped and, if `ignored` is a list, recorded there as (cell, title):
    non-integer numbers (recaps, PVs, OVAs) and numbers that do not increase within the page (a second
    table of specials whose numbering restarts).
    """
    ignored = [] if ignored is None else ignored
    table = EpisodeTable()
    table.feed(html)
    split = {int(k): v for k, v in (two_part_split or {}).items()}
    out = []          # [number, title, summary]
    pending = []      # numbered rows still waiting for a shared description (Friends)
    current = None    # episode that unnumbered continuation rows belong to
    for row in table.rows:
        number = number_of(row)
        restart = number is not None and out and number <= max(e[0] for e in out)
        if (number is not None and number in skip_numbers) or restart:
            ignored.append((row["header"], row["title"]))
            current, pending = None, []
            continue
        if number is not None:
            out.append([number, row["title"], row["summary"]])
            pending = pending[-1:] + [out[-1]]
            current = out[-1]
            continue
        if row["header"] is not None:
            ignored.append((row["header"], row["title"]))
            # A row with its own non-numeric row header ("PV", "SP-1", "13.5") is a special, not part of
            # the previous episode. Ignore it and anything attached to it until the next numbered row.
            # Rows without a row header (segment titles, credits) continue the current episode.
            current, pending = None, []
            continue
        if not out or current is None:
            continue  # unnumbered rows before the first episode, or after a special
        if row["title"]:
            current[1] = f"{current[1]} / {row['title']}" if current[1] else row["title"]
        if not row["summary"]:
            continue
        if split and len(pending) == 2 and pending[1][0] in split and not pending[0][2] and not pending[1][2]:
            first, second = pending
            marker = split[second[0]]
            left, sep, right = row["summary"].partition(marker)
            if not sep or not left.strip():
                raise ValueError(f"Two-part split marker not found for episode {second[0]}")
            first[2], second[2] = left.strip(), sep + right
            first[1], second[1] = first[1] + " (Part 1)", first[1] + " (Part 2)"
            continue
        if current[2]:
            raise ValueError(f"Episode {current[0]} has two descriptions")
        current[2] = row["summary"]
    return [tuple(e) for e in out]
