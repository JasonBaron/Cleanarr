import os
import unittest
from unittest.mock import patch

from downloads import download_view
from main import app
from managers import Manager
from werkzeug.exceptions import NotFound, ServiceUnavailable

CONFIG = {
    "url": "http://test.invalid",
    "apiKey": "fixture-key",
    "paths": {"/downloads": "/incoming"},
    "downloads": ["/incoming"],
}


class DownloadTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(
            patch(
                "downloads.configuration",
                return_value=dict.fromkeys(["radarr", "sonarr", "lidarr"], CONFIG),
            )
        )
        self.enterContext(patch.dict(os.environ, {"CLEANARR_PASSWORD": "fixture-only"}))
        self.record = {
            "path": "/downloads/test/1.mkv",
            "movie": {"id": 1, "path": "/movies/test"},
        }
        self.queue = []
        self.listing = [{"path": "/downloads/test"}]
        self.files = []
        self.calls = self.enterContext(
            patch.object(Manager, "get", side_effect=self.get)
        )
        self.key = download_view("radarr")["folders"][0]["id"]

    def get(self, endpoint, **params):
        if endpoint == "filesystem":
            self.assertEqual(params["path"], "/downloads/")
            return {"directories": self.listing}
        if endpoint == "manualimport":
            self.assertEqual(
                params, {"folder": "/downloads/test", "filterExistingFiles": "false"}
            )
            return [self.record]
        if endpoint == "queue":
            return {"totalRecords": len(self.queue), "records": self.queue}
        self.assertIn(endpoint, ["moviefile", "episodefile", "trackfile"])
        return self.files

    def test_preview_requires_current_folder_and_auth(self):
        self.assertEqual(
            app.test_client().get("/managers/sonarr/downloads").status_code, 401
        )
        with self.assertRaises(NotFound):
            download_view("sonarr", "unlisted")
        self.listing = [{"path": "/other/test"}]
        with self.assertRaises(ServiceUnavailable):
            download_view("radarr", self.key)
        self.assertFalse(
            any(c.args[0] == "manualimport" for c in self.calls.call_args_list)
        )

    def action(self, name):
        return download_view(name, self.key)["files"][0]["action"]

    def test_radarr_existing_even_without_rejection(self):
        self.assertEqual(self.action("radarr"), "Review manual import")
        self.files = [{"id": 5, "movieId": 1, "path": "/movies/test/1.mkv", "size": 10}]
        self.assertEqual(self.action("radarr"), "Compare existing file")
        self.queue = [
            {"id": 1, "outputPath": "/downloads/test/1.mkv", "status": "downloading"}
        ]
        self.assertEqual(self.action("radarr"), "Check queue first")

    def test_series_and_music_require_all_matches(self):
        for name, entity, parts in [
            ("sonarr", "series", "episodes"),
            ("lidarr", "artist", "tracks"),
        ]:
            self.record[entity] = {"id": 1, "path": "/library/title"}
            self.record[parts] = [{"id": 5, "hasFile": False}]
            self.assertEqual(self.action(name), "Review manual import")
            self.record[parts].append({"id": 7, "hasFile": True})
            self.assertEqual(self.action(name), "Verify assignment")
            self.record["rejections"] = [{"reason": "Missing tracks"}]
            self.assertEqual(self.action(name), "Resolve rejection")
            del self.record["rejections"]

    def test_bad_preview_paths(self):
        self.record["path"] = "/downloads/test-2/movie.mkv"
        with self.assertRaises(ServiceUnavailable):
            download_view("radarr", self.key)
