import os
import unittest
from unittest.mock import MagicMock, patch

from jobs import Job, plan_batch
from main import app
from managers import Manager, ScanManagers, protected
from werkzeug.exceptions import Conflict

CONFIG = {
    "url": "http://service:8989",
    "apiKey": "private-test-key",
    "webUrl": "https://service.invalid",
    "paths": {"/tv": "/data/tv", "/incoming": "/data/downloads"},
    "downloads": ["/data/downloads"],
}


def row():
    return {
        "key": "/library/metadata/1",
        "contentType": "episode",
        "media": [
            {"id": 1, "parts": [{"file": "/data/tv/Show/1.mkv", "size": 100}]},
            {"id": 2, "parts": [{"file": "/data/downloads/Show/1.mkv", "size": 80}]},
        ],
        "versionCount": 2,
        "library": "TV",
        "title": "Pilot",
    }


def fixture(endpoint, **params):
    return {
        "series": [
            {
                "id": 3,
                "title": "Show",
                "path": "/tv/Show",
                "qualityProfileId": 1,
                "monitored": True,
            },
            {"id": 4, "title": "Other", "path": "/tv/Other"},
        ],
        "qualityprofile": [{"id": 1, "name": "HD"}],
        "episodefile": [
            {
                "id": 5,
                "seriesId": 3,
                "path": "/tv/Show/1.mkv",
                "size": 100,
                "qualityCutoffNotMet": False,
            }
        ]
        if params.get("seriesId") == 3
        else [],
        "queue": {"records": [], "totalRecords": 0},
        "trackfile": [
            {"artistId": 7, "id": 10, "size": 65, "path": "/music/Song.flac"}
        ],
        "track": [
            {"trackFileId": 10, "albumId": 1, "title": "Song", "trackNumber": "01"}
        ],
        "album": [{"id": 1, "title": "Album"}],
    }[endpoint]


class TestManagers(unittest.TestCase):
    def setUp(self):
        self.api = self.enterContext(patch.object(Manager, "get", side_effect=fixture))
        self.enterContext(
            patch(
                "managers.configuration",
                return_value={"sonarr": CONFIG, "lidarr": CONFIG},
            )
        )
        self.enterContext(
            patch.dict(os.environ, {"CLEANARR_PASSWORD": "test", "ALLOW_DELETE": "1"})
        )
        self.auth = ("cleanarr", "test")

    def test_protect_exact_match_and_reuse(self):
        scan = ScanManagers()
        r = row()
        scan.annotate(r)
        scan.annotate(row())
        self.assertEqual(self.api.call_count, 4)
        a, b = r["media"]
        self.assertEqual(a["management"]["profile"], "HD")
        self.assertTrue(protected(r, a))
        self.assertFalse(protected(r, b))
        self.assertEqual(b["management"]["state"], "download")
        self.assertEqual(scan.loaded["sonarr"].path("/tv-other/test"), "/tv-other/test")
        j = Job("dupes")
        j.rows = [r]
        j.running = False
        with self.assertRaises(Conflict):
            plan_batch(j, j.id, [[r["key"], 1]])
        self.assertEqual(len(plan_batch(j, j.id, [[r["key"], 2]])), 1)

    def test_conflicting_paths(self):
        r = row()
        r["media"][1]["parts"][0]["file"] = "/data/tv/Other/1.mkv"
        ScanManagers().annotate(r)
        self.assertEqual(r["management"]["entries"], ["Show", "Other"])
        self.assertTrue(protected(r, r["media"][1]))

    def test_queue_and_quality(self):
        for endpoint in ["queue", "episodefile"]:

            def mock(path, endpoint=endpoint, **params):
                data = fixture(path, **params)
                if path == endpoint == "queue":
                    return {
                        "records": [
                            {
                                "id": 7,
                                "outputPath": "/incoming/Show",
                                "trackedDownloadState": "importBlocked",
                            }
                        ],
                        "totalRecords": 1,
                    }
                if path == endpoint == "episodefile":
                    data[0]["qualityCutoffNotMet"] = True
                return data

            self.api.side_effect = mock
            r = row()
            ScanManagers().annotate(r)
            self.assertTrue(protected(r, r["media"][1]))
            self.assertIn(
                "queue" if endpoint == "queue" else "cutoff", r["management"]["reason"]
            )

    def test_mismatch_and_failure_hold(self):
        r = row()
        r["media"][0]["parts"][0]["size"] = 5
        ScanManagers().annotate(r)
        self.assertTrue(protected(r, r["media"][1]))
        self.api.side_effect = ValueError("private-test-key")
        r = row()
        ScanManagers().annotate(r)
        self.assertTrue(protected(r, r["media"][0]))
        resp = app.test_client().get("/managers/sonarr", auth=self.auth)
        self.assertEqual(resp.status_code, 503)
        self.assertNotIn(CONFIG["apiKey"], resp.text)

    def test_auth_and_artist_file_links(self):
        client = app.test_client()
        self.assertEqual(client.get("/managers/lidarr").status_code, 401)
        self.assertEqual(
            client.get("/managers/radarr", auth=self.auth).status_code, 404
        )
        self.assertEqual(
            client.post(
                "/managers/lidarr", auth=self.auth, json={}, headers={"X-Cleanarr": "1"}
            ).status_code,
            405,
        )
        resp = client.get("/managers/lidarr/files/7", auth=self.auth)
        self.assertEqual(resp.json["files"][0]["tracks"], ["Album · 01 Song"])
        self.assertNotIn(CONFIG["apiKey"], resp.text)


class TestTransport(unittest.TestCase):
    @patch("managers.requests.Session")
    def test_no_redirect_or_url_credentials(self, session):
        fetch = session.return_value.__enter__.return_value.get
        fetch.return_value.__enter__.return_value = MagicMock(status_code=302)
        with self.assertRaises(ValueError):
            Manager("radarr", CONFIG).get("movie")
        self.assertEqual(fetch.call_args.args[0], "http://service:8989/api/v3/movie")
        self.assertFalse(fetch.call_args.kwargs["allow_redirects"])
        self.assertEqual(
            fetch.call_args.kwargs["headers"]["X-Api-Key"], CONFIG["apiKey"]
        )
