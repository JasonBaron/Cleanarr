import json
import os
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from database import Database
from fake_plex import FakePlex
from jobs import Queue
from main import app
from plexwrapper import PlexWrapper
from werkzeug.exceptions import Conflict, ServiceUnavailable

AUTH = ("cleanarr", "fixture-password")
HEADERS = {"X-Cleanarr": "1"}


def selection(item):
    copy = item["media"][-1]
    return {
        "content_key": item["key"],
        "library_name": item["library"],
        "media_id": copy["id"],
        "parts": copy["parts"],
    }


class TestCleanarr(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.db = Path(tmp.name) / "db.json"
        self.fake = FakePlex()
        self.queue = Queue()
        self.enterContext(
            patch.dict(
                os.environ,
                {
                    "PLEX_BASE_URL": "http://fixture.invalid",
                    "PLEX_WEB_URL": "",
                    "PLEX_TOKEN": "fixture-token",
                    "LIBRARY_NAMES": "Movies;TV Shows",
                    "CONFIG_DIR": tmp.name,
                    "PAGE_SIZE": "50",
                    "ALLOW_DELETE": "1",
                    "CLEANARR_PASSWORD": AUTH[1],
                },
            )
        )
        self.enterContext(patch("requests.Session.send", side_effect=self.fake.send))
        self.enterContext(patch("main.queue", self.queue))
        self.client = app.test_client()
        self.token = self.client.get("/server/csrf", auth=AUTH).json["token"]

    def post(self, data, path="/jobs"):
        return self.client.post(
            path, json=data, auth=AUTH, headers={**HEADERS, "X-CSRFToken": self.token}
        )

    def wait(self):
        deadline = time.monotonic() + 45
        while self.queue.current.running:
            self.assertLess(time.monotonic(), deadline)
            time.sleep(0.005)
        return self.client.get("/jobs", auth=AUTH).json["job"]

    def test_browser_url_and_track_checks(self):
        self.assertEqual(
            PlexWrapper().get_server_info()["url"],
            "http://fixture.invalid/web/index.html",
        )
        os.environ["PLEX_WEB_URL"] = "https://proxy.example.org/plex/"
        plex = PlexWrapper()
        self.assertEqual(
            plex.get_server_info()["url"],
            "https://proxy.example.org/plex/web/index.html",
        )
        row = plex.list_page(1)[0][0]
        self.assertTrue(
            row["url"].startswith(
                "https://proxy.example.org/plex/web/index.html#!/server/fixture/details?key="
            )
        )
        self.assertFalse(row["changed"])
        self.assertEqual(row["media"][0]["audioLanguages"], ["eng"])
        self.assertTrue(row["media"][0]["available"])
        self.fake.accessible = False
        self.assertFalse(plex.list_page(1)[0][0]["media"][0]["available"])
        for value in (
            "javascript:alert(1)",
            "https://a:b@test",
            "https://host?token=x",
            "https://test:bad",
        ):
            os.environ["PLEX_WEB_URL"] = value
            with self.assertRaises(ServiceUnavailable):
                PlexWrapper()

    def test_large_batch_and_reconnect(self):
        self.assertEqual(self.post({"kind": "dupes"}).status_code, 202)
        scan = self.wait()
        self.assertFalse(scan["error"])
        self.assertEqual(scan["page"], 5)
        self.assertEqual(len(scan["rows"]), 251)
        self.assertEqual(len({i["key"] for i in scan["rows"]}), 251)
        self.assertLess(len(self.fake.requests), 25)
        entries = [
            [i["key"], i["media"][-1]["id"]]
            for i in scan["rows"]
            if i["library"] == "Movies"
        ]
        self.assertEqual(
            self.post(
                {"kind": "delete", "scanId": scan["id"], "entries": entries}
            ).status_code,
            202,
        )
        done = self.wait()
        self.assertEqual(done["count"], 250)
        self.assertEqual(len(self.fake.deleted), 249)
        self.assertIn("Plex denied", done["rows"][102]["error"])
        self.assertEqual(sum(bool(r["error"]) for r in done["rows"]), 1)
        self.assertEqual(self.fake.deleted[-1], 250)
        self.assertEqual(Database().totals()["Movies"], 249 * 3000000000)
        delta = self.client.get(
            "/jobs?id=" + done["id"] + "&offset=103", auth=AUTH
        ).json["job"]
        self.assertEqual(len(delta["rows"]), 147)
        self.assertEqual(delta["rows"][0]["mediaId"], 1042)

    def test_samples_continue_past_empty_page(self):
        os.environ.update(PAGE_SIZE="1", LIBRARY_NAMES="Movies")
        self.fake.count = 3
        self.post({"kind": "samples"})
        result = self.wait()
        self.assertEqual(result["page"], 3)
        self.assertEqual([i["key"] for i in result["rows"]], ["/library/metadata/2"])

    def test_episodes(self):
        os.environ["LIBRARY_NAMES"] = "TV Shows"
        item = PlexWrapper().list_page(1, samples=True)[0][0]
        self.assertEqual(item["seriesTitle"], "Wild Coast")
        self.assertEqual(item["seasonEpisode"], "s01e03")
        self.assertEqual(len(item["media"]), 1)

    def test_no_last_inaccessible_shared_or_changed_copy(self):
        plex = PlexWrapper()
        entry = selection(plex.list_page(1)[0][0])
        args = [entry[k] for k in ("library_name", "content_key", "media_id", "parts")]
        self.fake.single.add(1)
        with self.assertRaises(Conflict):
            plex.delete_media(*args)
        self.fake.single.clear()
        self.fake.accessible = False
        with self.assertRaises(Conflict):
            plex.delete_media(*args)
        self.fake.accessible = True
        self.fake.shared = True
        with self.assertRaises(Conflict):
            plex.delete_media(*args)
        self.fake.shared = False
        with self.assertRaises(Conflict):
            plex.delete_media("TV Shows", *args[1:])
        entry["parts"][0]["file"] = "changed"
        with self.assertRaises(Conflict):
            plex.delete_media(*args)
        self.assertFalse(self.fake.deleted)

    def test_security_and_read_only(self):
        self.assertEqual(self.client.get("/healthz").status_code, 200)
        self.assertEqual(self.client.get("/server/info").status_code, 401)
        self.assertEqual(self.client.get("/server/proxy", auth=AUTH).status_code, 404)
        self.assertEqual(
            self.client.get(
                "/server/thumbnail?content_key=invalid", auth=AUTH
            ).status_code,
            400,
        )
        self.assertEqual(self.client.post("/jobs", json={}, auth=AUTH).status_code, 403)
        os.environ["ALLOW_DELETE"] = "0"
        self.assertEqual(self.post({"kind": "delete", "entries": []}).status_code, 403)
        self.assertFalse(self.fake.requests)

    def test_csrf_and_same_origin(self):
        self.assertEqual(self.client.get("/server/csrf").status_code, 401)
        other = app.test_client()
        response = other.get("/server/csrf", auth=AUTH)
        for flag in ("Secure", "HttpOnly", "SameSite=Strict", "Path=/"):
            self.assertIn(flag, response.headers["Set-Cookie"])
        self.assertEqual(response.headers["Cache-Control"], "no-store")
        for path in ("/jobs", "/jobs/stop", "/content/ignore", "/content/unignore"):
            for extra in (
                {},
                {"X-CSRFToken": response.json["token"]},
                {"X-CSRFToken": self.token, "Sec-Fetch-Site": "cross-site"},
            ):
                r = self.client.post(
                    path, json={}, auth=AUTH, headers={**HEADERS, **extra}
                )
                self.assertEqual(r.status_code, 403)
            preflight = self.client.options(
                path,
                auth=AUTH,
                headers={
                    "Origin": "https://external.invalid",
                    "Access-Control-Request-Method": "POST",
                },
            )
            self.assertNotIn("Access-Control-Allow-Origin", preflight.headers)
        self.assertFalse(self.fake.requests)
        headers = {
            **HEADERS,
            "X-CSRFToken": self.token,
            "Referer": "https://localhost/",
        }
        data = {"content_key": "/library/metadata/1"}
        self.assertEqual(
            self.client.post(
                "/content/ignore",
                json=data,
                auth=AUTH,
                headers=headers,
                base_url="https://localhost",
            ).status_code,
            200,
        )
        headers["Referer"] = "https://external.invalid/"
        self.assertEqual(
            self.client.post(
                "/content/unignore",
                json=data,
                auth=AUTH,
                headers=headers,
                base_url="https://localhost",
            ).status_code,
            403,
        )

    def test_static_files_confined_and_no_fallback(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            static = root / "static"
            static.mkdir()
            (static / "index.html").write_text("fixture")
            (root / "private.txt").write_text("outside")
            with patch.object(app, "_static_folder", str(static)):
                with self.client.get("/", auth=AUTH) as r:
                    self.assertEqual(r.data, b"fixture")
                for path in ("/private.txt", "/static/../private.txt", "/missing"):
                    self.assertEqual(self.client.get(path, auth=AUTH).status_code, 404)

    def test_stop_and_reject_overlap(self):
        self.fake.delay = 0.03
        self.post({"kind": "dupes"})
        scan = self.wait()
        entries = [[i["key"], i["media"][-1]["id"]] for i in scan["rows"]]
        self.assertEqual(
            self.post(
                {"kind": "delete", "scanId": scan["id"], "entries": entries}
            ).status_code,
            202,
        )
        self.assertEqual(
            self.post(
                {"kind": "delete", "scanId": scan["id"], "entries": entries}
            ).status_code,
            409,
        )
        self.post({"id": self.queue.current.id}, "/jobs/stop")
        done = self.wait()
        self.assertTrue(done["stopped"])
        self.assertLess(done["count"], len(entries))

    def test_preserve_db_and_counters(self):
        self.db.write_text(
            '{"_default":{"1":{"TV Shows":42}},"ignored":{"3":{"key":"a"}}}'
        )
        db = Database()
        with ThreadPoolExecutor(max_workers=6) as pool:
            list(pool.map(lambda _: db.record("Movies", 1), range(80)))
        db.ignore("a", True)
        self.assertEqual(db.totals(), {"TV Shows": 42, "Movies": 80})
        self.assertEqual(len(db.read()["ignored"]), 1)
        db.ignore("a", False)
        self.assertFalse(db.ignored())

    def test_reject_stale_or_repeated_selection(self):
        self.fake.count = 2
        self.post({"kind": "dupes"})
        scan = self.wait()
        pair = ["/library/metadata/1", 12]
        for scan_id, entries, code in [
            ("expired", [pair], 409),
            (scan["id"], [pair, pair], 400),
            (scan["id"], [pair, [pair[0], 11]], 409),
            (scan["id"], [[pair[0], 999]], 400),
        ]:
            self.assertEqual(
                self.post(
                    {"kind": "delete", "scanId": scan_id, "entries": entries}
                ).status_code,
                code,
            )
        self.assertFalse(self.fake.deleted)

    def test_corrupted_db_fails_closed(self):
        self.db.write_text('{"ignored":{}}x')
        self.assertEqual(
            self.client.get("/server/deleted-sizes", auth=AUTH).status_code, 503
        )
        with self.assertRaises(json.JSONDecodeError):
            Database().record("Movies", 1)
        self.assertEqual(self.db.read_text(), '{"ignored":{}}x')
