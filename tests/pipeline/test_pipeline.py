"""Unit tests for the v5 data pipeline helpers.  Run: python -m unittest discover -s tests/pipeline"""
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1] / "pipeline"))

import wiki_parser  # noqa: E402
from common import season_episode  # noqa: E402
from reddit_rules import (anonymize, clean, duplicate_key, overall_episode, select_threads,  # noqa: E402
                          spoiler_spans, words)

TABLE = (HERE / "fixtures" / "episode_table.html").read_text(encoding="utf-8")


class WikipediaParser(unittest.TestCase):
    def test_single_row_episode_drops_citations(self):
        number, title, summary = wiki_parser.episodes(TABLE, {"4": "Later,"})[0]
        self.assertEqual((number, title, summary), (1, "Pilot", "Ann meets Bob. They argue."))

    def test_segment_rows_join_titles_and_keep_description(self):
        episode = wiki_parser.episodes(TABLE, {"4": "Later,"})[1]
        self.assertEqual(episode, (2, "First Part / Second Part", "Bob leaves town. Ann stays."))

    def test_shared_two_part_description_is_split_at_pinned_marker(self):
        third, fourth = wiki_parser.episodes(TABLE, {"4": "Later,"})[2:4]
        self.assertEqual(third, (3, "Double, Part One (Part 1)", "Ann finds a map."))
        self.assertEqual(fourth, (4, "Double, Part One (Part 2)", "Later, Bob returns with the key."))

    def test_specials_without_numbers_are_ignored(self):
        self.assertEqual([e[0] for e in wiki_parser.episodes(TABLE, {"4": "Later,"})], [1, 2, 3, 4])

    def test_missing_split_marker_fails_instead_of_guessing(self):
        with self.assertRaises(ValueError):
            wiki_parser.episodes(TABLE, {"4": "Not in the text"})

    def test_shared_description_without_split_goes_to_last_part_only(self):
        third, fourth = wiki_parser.episodes(TABLE)[2:4]
        self.assertEqual(third[2], "")
        self.assertTrue(fourth[2].startswith("Ann finds a map"))

    def test_recaps_and_restarted_special_tables_are_not_episodes(self):
        row = lambda n, title, text: (f'<tr class="vevent"><th scope="row">{n}</th><td class="summary">"{title}"</td></tr>'
                                      f'<tr class="expand-child"><td class="description">{text}</td></tr>')
        html = ('<table class="wikiepisodetable">' + row(13, "Finale", "The wall holds.") + row("13.5", "Recap", "A recap.")
                + '</table><table class="wikiepisodetable">' + row(1, "OVA", "A side story.") + '</table>')
        ignored = []
        self.assertEqual(wiki_parser.episodes(html, ignored=ignored), [(13, "Finale", "The wall holds.")])
        self.assertEqual(ignored, [("13.5", "Recap"), ("1", "OVA")])

    def test_season_episode_from_config_sizes(self):
        self.assertEqual(season_episode(25, [24, 24]), (2, 1))
        with self.assertRaises(ValueError):
            season_episode(49, [24, 24])


class ThreadTitles(unittest.TestCase):
    def test_titles_map_to_overall_episodes(self):
        cases = [
            ("attack_on_titan", "[Spoilers] Shingeki no Kyojin Season 3 - Episode 38 discussion", [25, 12, 22, 35], 38),
            ("attack_on_titan", "Shingeki no Kyojin: The Final Season Part 2 - Episode 1 discussion", [25, 12, 22, 35], 76),
            ("demon_slayer_kimetsu_no_yaiba", "Kimetsu no Yaiba: Yuukaku-hen - Episode 2 discussion", [26, 18, 11, 8], 35),
            ("kaguya_sama_love_is_war", "Kaguya-sama wa Kokurasetai: Ultra Romantic - Episode 3 discussion", [12, 12, 13], 27),
            ("better_call_saul", "Better Call Saul S02E03 Post-Episode Discussion", [10, 10, 10, 10, 10, 13], 13),
            ("better_call_saul", "Better Call Saul S02E03 Pre-Episode Discussion", [10, 10, 10, 10, 10, 13], None),
            ("arcane", "Arcane - Act 2, Ep 2 Discussion", [9, 9], 5),
            ("my_hero_academia", "Boku no Hero Academia Season 4 - Episode 2 discussion", [13, 25, 25, 25, 25, 25, 21], 65),
        ]
        for rule, title, seasons, expected in cases:
            with self.subTest(title=title):
                self.assertEqual(overall_episode(rule, title, seasons), expected)

    def test_busiest_discussion_thread_wins(self):
        rows = [{"id": "a", "title": "Arcane - Act 1, Ep 1 Discussion", "num_comments": 50},
                {"id": "b", "title": "Arcane - Act 1, Ep 1 Discussion", "num_comments": 80},
                {"id": "c", "title": "Arcane - Act 1, Ep 2 Discussion", "num_comments": 5},
                {"id": "d", "title": "Arcane - Act 1, Ep 3 Fan art", "num_comments": 500}]
        chosen = select_threads(rows, "arcane", [9, 9], min_comments=30)
        self.assertEqual({e: r["id"] for e, r in chosen.items()}, {1: "b"})


class SpoilerTagsAndCleaning(unittest.TestCase):
    def test_both_tag_styles_are_extracted(self):
        body = 'Wow >!he dies at the end!< and [AoT](/s "the wall is made of titans") lol'
        self.assertEqual(spoiler_spans(body), ["he dies at the end", "the wall is made of titans"])

    def test_untagged_comment_has_no_spans(self):
        self.assertEqual(spoiler_spans("Great episode > all others"), [])

    def test_clean_removes_markup_quotes_and_links(self):
        body = "> quoted line\n**Bold** [link text](https://example.com) and https://x.y/z &amp; more"
        self.assertEqual(clean(body), "Bold link text and & more")
        self.assertEqual(words("It's a test, really"), 4)

    def test_mentions_are_replaced_consistently(self):
        text = anonymize("ask u/Some_User or /u/other-name, then u/some_user again")
        self.assertNotIn("Some_User", text)
        self.assertNotIn("other-name", text)
        handles = [w for w in text.replace(",", "").split() if "anon" in w]
        self.assertEqual(len(handles), 3)
        self.assertEqual(handles[0], handles[2])

    def test_duplicate_key_ignores_case_and_punctuation(self):
        self.assertEqual(duplicate_key("He DIES!!"), duplicate_key("he dies"))


if __name__ == "__main__":
    unittest.main()
