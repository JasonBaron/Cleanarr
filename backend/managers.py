"""Read-only manager APIs. The browser never supplies a URL or an API key."""

import json
import os
import posixpath
import re
from functools import cached_property
from pathlib import Path
from urllib.parse import urlsplit

import requests
from werkzeug.exceptions import NotFound, ServiceUnavailable

APPS = {
    "sonarr": ("v3", "series", "episodefile", "episodeFileCount"),
    "radarr": ("v3", "movie", "moviefile", "movieFileCount"),
    "lidarr": ("v1", "artist", "trackfile", "trackFileCount"),
}
KINDS = {"episode": "sonarr", "movie": "radarr", "track": "lidarr"}


def configuration():
    file = os.getenv("MANAGERS_FILE")
    if not file:
        return {}
    try:
        config = json.loads(Path(file).read_text())
        if not isinstance(config, dict) or not config or set(config) - APPS.keys():
            raise ValueError
        return config
    except (OSError, ValueError) as exc:
        raise ServiceUnavailable(
            "Check MANAGERS_FILE. Manager protection is unavailable."
        ) from exc


def base_url(value):
    url = urlsplit(value)
    if (
        url.scheme not in ("http", "https")
        or not url.hostname
        or url.username is not None
        or re.search(r"[\s\\?#]", value)
        or url.port == 0
    ):
        raise ValueError
    return value.rstrip("/")


def absolute(value):
    if (
        not isinstance(value, str)
        or not value.startswith("/")
        or ".." in value.split("/")
    ):
        raise ValueError
    return posixpath.normpath("/" + value.lstrip("/"))


def parents(path):
    while path not in ("", "/", "//"):
        yield path
        path = posixpath.dirname(path)


def quality(record):
    return ((record.get("quality") or {}).get("quality") or {}).get(
        "name"
    ) or "Unknown quality"


class CopyMismatch(ValueError):
    """A stale or missing Plex file should hold only this title."""


class Manager:
    def __init__(self, name, config):
        self.name = name
        version, self.entity, self.files_endpoint, self.count = APPS[name]
        self.base = base_url(config["url"]) + "/api/" + version + "/"
        self.web = base_url(config["webUrl"]) if config.get("webUrl") else ""
        self.key = config["apiKey"]
        if not isinstance(self.key, str) or not self.key.strip():
            raise ValueError
        self.mapping = {
            absolute(k): absolute(v) for k, v in config.get("paths", {}).items()
        }
        self.downloads = {absolute(v) for v in config.get("downloads", [])}
        self.cache = {}

    def get(self, endpoint, **params):
        with requests.Session() as session:
            session.trust_env = False
            with session.get(
                self.base + endpoint,
                params=params,
                headers={"X-Api-Key": self.key, "Accept": "application/json"},
                timeout=(4, 25),
                allow_redirects=False,
            ) as response:
                if response.status_code != 200:
                    raise ValueError
                return response.json()

    def path(self, raw):
        path = absolute(raw)
        for prefix in parents(path):
            if prefix in self.mapping:
                return absolute(self.mapping[prefix].rstrip("/") + path[len(prefix) :])
        return path

    @cached_property
    def catalog(self):
        profiles = {p["id"]: p["name"] for p in self.get("qualityprofile")}
        result = {}
        for record in self.get(self.entity):
            rid = record["id"]
            stats = record.get("statistics") or {}
            root = self.path(record["path"])
            result[rid] = {
                "id": rid,
                "title": record.get("artistName") or record["title"],
                "year": record.get("year"),
                "folder": root,
                "monitored": record.get("monitored"),
                "profile": profiles.get(
                    record.get("qualityProfileId"), "Unknown profile"
                ),
                "count": stats.get(self.count, int(bool(record.get("hasFile")))),
                "bytes": stats.get("sizeOnDisk", record.get("sizeOnDisk", 0)),
            }
        return result

    @cached_property
    def folders(self):
        locations = {}
        for owner in self.catalog.values():
            locations.setdefault(owner["folder"], []).append(owner["id"])
        return locations

    @cached_property
    def queue(self):
        page = self.get(
            "queue",
            pageSize=500,
            includeUnknownArtistItems="true",
            includeUnknownSeriesItems="true",
            includeUnknownMovieItems="true",
        )
        results = []
        for entry in page["records"]:
            messages = [
                m
                for g in entry.get("statusMessages") or []
                for m in g.get("messages") or []
                if isinstance(m, str)
            ]
            state = (
                entry.get("trackedDownloadState") or entry.get("status") or "unknown"
            )
            warning = entry.get("trackedDownloadStatus") in (
                "warning",
                "error",
            ) or state in ("importFailed", "importBlocked", "failed")
            reason = next(iter(messages), "")
            if self.key in reason or re.search(
                r"https?://|api.?key|password|token", reason, re.IGNORECASE
            ):
                reason = "Review the import message in the manager."
            results.append(
                {
                    "id": entry["id"],
                    "owner": entry.get(self.entity + "Id"),
                    "title": entry.get("title", "Unknown release"),
                    "state": state,
                    "warning": warning,
                    "reason": reason[:450],
                    "quality": quality(entry),
                    "path": self.path(entry["outputPath"])
                    if (entry.get("outputPath") or "").startswith("/")
                    else "",
                }
            )
        return {
            "records": sorted(results, key=lambda x: not x["warning"]),
            "total": page["totalRecords"],
        }

    def files(self, rid):
        if rid in self.cache:
            return self.cache[rid]
        items = self.get(self.files_endpoint, **{self.entity + "Id": rid})
        result = {}
        for f in items:
            if f.get(self.entity + "Id") != rid:
                raise ValueError
            path = self.path(f["path"])
            if path in result:
                raise ValueError
            result[path] = {
                "path": path,
                "id": f["id"],
                "size": f["size"],
                "quality": quality(f),
                "cutoff": f.get("qualityCutoffNotMet"),
                "score": f.get("customFormatScore"),
            }
        self.cache[rid] = result
        return result

    def details(self, rid):
        files = list(self.files(rid).values())
        if self.name == "lidarr":
            albums = {a["id"]: a for a in self.get("album", artistId=rid)}
            tracks = {}
            for t in self.get("track", artistId=rid):
                if t.get("trackFileId"):
                    tracks.setdefault(t["trackFileId"], []).append(t)
            for f in files:
                labels = []
                for t in tracks.get(f["id"], []):
                    album = albums.get(t["albumId"], {})
                    labels.append(
                        f"{album.get('title', 'Unknown album')} · {t['trackNumber']} {t['title']}"
                    )
                f["tracks"] = labels
        return files

    def dashboard(self):
        return {
            "name": self.name,
            "web": self.web,
            "queue": self.queue,
            "entries": list(self.catalog.values()),
        }

    def classify(self, copy):
        try:
            paths = [absolute(p["file"]) for p in copy["parts"]]
            if not paths:
                raise ValueError
        except (KeyError, ValueError) as exc:
            raise CopyMismatch from exc
        matches = []
        owners = set()
        queue = set()
        download = False
        for part, path in zip(copy["parts"], paths):
            folders = set(parents(path))
            download |= bool(self.downloads & folders)
            for q in self.queue["records"]:
                if q["path"] in folders:
                    queue.add(q["state"])
            for folder in sorted(folders & self.folders.keys()):
                for rid in self.folders[folder]:
                    owners.add(rid)
                    match = self.files(rid).get(path)
                    if match:
                        if not match["size"] or match["size"] != part["size"]:
                            raise CopyMismatch
                        matches.append((rid, match))
        tracked = bool(matches)
        status = "tracked" if tracked else "download" if download else "untracked"
        result = {"state": status, "queued": sorted(queue), "owners": sorted(owners)}
        if matches:
            rid, record = matches[0]
            result.update(
                owner=self.catalog[rid]["title"],
                profile=self.catalog[rid]["profile"],
                monitored=self.catalog[rid]["monitored"],
                quality=record["quality"],
                cutoff=record["cutoff"],
            )
        return result

    def annotate(self, row):
        for copy in row["media"]:
            copy["management"] = self.classify(copy)
        copies = [m["management"] for m in row["media"]]
        owners = {rid for m in copies for rid in m["owners"]}
        tracked = [m for m in copies if m["state"] == "tracked"]
        if self.queue["total"] > len(self.queue["records"]):
            reason = "Queue exceeds 500 results. Review pending imports in the manager."
        elif len(owners) > 1:
            reason = "Different manager entries share this Plex title. Check naming and folder assignments."
        elif any(m["queued"] for m in copies):
            reason = "A file is in the download queue. Resolve the import in the manager first."
        elif not tracked:
            reason = "No tracked copy. Verify the import before cleanup."
        elif any(m["cutoff"] for m in tracked):
            reason = "Managed quality cutoff not met. Review upgrades in the manager."
        elif len(tracked) > 1:
            reason = "Multiple tracked files. Verify the manager assignments."
        else:
            reason = ""
        row["management"] = {
            "name": self.name,
            "web": self.web,
            "reason": reason,
            "entries": [self.catalog[r]["title"] for r in sorted(owners)],
            "hold": bool(reason),
        }


class ScanManagers:
    def __init__(self):
        self.config = configuration()
        self.loaded = {}
        self.failed = set()

    def annotate(self, row):
        name = KINDS.get(row.get("contentType"))
        if name not in self.config:
            return
        try:
            if name in self.failed:
                raise ValueError
            if name not in self.loaded:
                self.loaded[name] = Manager(name, self.config[name])
            self.loaded[name].annotate(row)
        except Exception as exc:  # noqa: BLE001 - fail closed without exposing API responses
            if not isinstance(exc, CopyMismatch):
                self.failed.add(name)
            row["management"] = {
                "name": name,
                "hold": True,
                "reason": "File details do not match. Rescan before cleanup."
                if isinstance(exc, CopyMismatch)
                else "Manager lookup incomplete. Check the connection and rescan.",
                "entries": [],
                "web": "",
            }
            for copy in row["media"]:
                copy.pop("management", None)


def protected(row, copy):
    info = row.get("management")
    return bool(
        info
        and (
            info["hold"]
            or copy.get("management", {}).get("state") not in ("download", "untracked")
        )
    )


def manager_view(name, rid=None):
    config = configuration()
    if name not in config:
        raise NotFound("Manager is not configured.")
    try:
        manager = Manager(name, config[name])
        if rid is None:
            return manager.dashboard()
        return {"files": manager.details(rid)}
    except Exception as exc:
        raise ServiceUnavailable(
            "Manager unavailable. Check connectivity, path mappings and credentials."
        ) from exc
