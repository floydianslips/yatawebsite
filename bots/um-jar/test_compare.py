"""Tests for compare.py. Run: python3 bots/um-jar/test_compare.py. No network."""

import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "shared"))

import compare as cp  # noqa: E402

RSS = """<rss><channel>
<item><title>Trailer</title><pubDate>Mon, 21 Dec 2026 10:00:00 GMT</pubDate><guid>t</guid>
 <itunes:duration>2:10</itunes:duration><enclosure url="https://a/t.mp3" type="audio/mpeg"/></item>
<item><title>Ep 2</title><pubDate>Sun, 20 Dec 2026 10:00:00 GMT</pubDate><guid>e2</guid>
 <itunes:duration>1:02:00</itunes:duration><enclosure url="https://a/2.mp3" type="audio/mpeg"/></item>
<item><title>Ep 3 &amp; more</title><pubDate>Mon, 21 Dec 2026 09:00:00 GMT</pubDate><guid>e3</guid>
 <itunes:duration>3600</itunes:duration><enclosure url="https://a/3.mp3" type="audio/mpeg"/></item>
<item><title>No audio</title><pubDate>Tue, 22 Dec 2026 09:00:00 GMT</pubDate><guid>x</guid></item>
<item><title>Ep 1</title><pubDate>Sat, 19 Dec 2026 10:00:00 GMT</pubDate><guid>e1</guid>
 <enclosure url="https://a/1.mp3" type="audio/mpeg"/></item>
</channel></rss>"""


def test_duration_minutes():
    assert cp.duration_minutes("1:02:00") == 62
    assert cp.duration_minutes("45:30") == 45.5
    assert cp.duration_minutes("2700") == 45
    assert cp.duration_minutes("") is None and cp.duration_minutes("soon") is None


def test_latest_full_episodes_newest_first():
    eps = cp.latest_episodes(RSS, 2)
    assert [e["title"] for e in eps] == ["Ep 3 & more", "Ep 2"]   # no trailer, no audio-less item
    assert eps[0]["date"] == "2026-12-21" and eps[0]["audio"] == "https://a/3.mp3"
    assert len(eps[0]["key"]) == 12 and eps[0]["key"] != eps[1]["key"]
    assert [e["title"] for e in cp.latest_episodes(RSS, 5)][-1] == "Ep 1"  # no duration: kept
    assert len(cp.latest_episodes(RSS, 0)) == 3                            # 0: all of them


def test_count_vtt_and_summary():
    vtt = "WEBVTT\n\n1\n00:00:00.000 --> 00:00:04.000\nUm, so it was, like, uh, huge.\n\n" \
          "2\n00:00:04.000 --> 00:00:08.000\nI like that one\n"
    got = cp.count_vtt(vtt)
    assert got == {"ums": 2, "uhs": 1, "likes": 1, "words": 11}
    s = cp.summarize("Show", "https://f", [{"title": "a", "date": None, **got}, {"title": "b", "date": None, **got}])
    assert s["ums"] == 4 and s["words"] == 22 and s["ums_per_100"] == 18.18 and s["fillers_per_100"] == 27.27
    assert len(s["episodes"]) == 2


def test_load_shows():
    f = Path(tempfile.mkdtemp()) / "shows.txt"
    f.write_text("# c\nA Show | https://a/feed  # note\nBad | http://insecure\nnobar\n"
                 "Small | https://s/feed | all\nSome | https://m/feed | 5\nOdd | https://o/feed | lots\n")
    assert cp.load_shows(f) == [("A Show", "https://a/feed", None), ("Small", "https://s/feed", 0),
                                ("Some", "https://m/feed", 5), ("Odd", "https://o/feed", None)]


def test_a_show_not_counted_this_run_keeps_its_last_numbers(tmp_path=None):
    import tempfile
    d = Path(tmp_path or tempfile.mkdtemp())
    p = d / "compare.json"
    p.write_text(__import__("json").dumps({"shows": [{"name": "Rogan", "ums_per_100": 0.2}, {"name": "Gone", "ums_per_100": 1},
                                        {"name": "LB", "ums_per_100": 1.2}]}))
    new = [{"name": "LB", "ums_per_100": 1.25}]
    got = cp.keep_earlier(new, ["LB", "Rogan"], p)
    assert [s["name"] for s in got] == ["LB", "Rogan"] and got[0]["ums_per_100"] == 1.25
    assert cp.keep_earlier(new, ["LB"], d / "missing.json") == new


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
