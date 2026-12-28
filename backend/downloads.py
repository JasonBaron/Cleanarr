"""Read-only download review using server-configured manager roots."""

import hashlib
import posixpath
import re

from managers import Manager, absolute, configuration, parents, quality
from werkzeug.exceptions import NotFound, ServiceUnavailable


def folders(manager):
    """Only offer immediate children returned by the manager, never browser paths."""
    result = {}
    for root in sorted(manager.downloads):
        if root == "/":
            raise ValueError
        local = next((k for k, v in manager.mapping.items() if v == root), root)
        listing = manager.get("filesystem", path=local + "/", includeFiles="true")
        for entry in listing["directories"]:
            folder = absolute(entry["path"])
            path = manager.path(folder)
            if posixpath.dirname(folder) != local or posixpath.dirname(path) != root:
                raise ValueError
            key = hashlib.sha256(folder.encode()).hexdigest()
            states = {
                r["state"]
                for r in manager.queue["records"]
                if folder_match(path, r["path"])
            }
            result[key] = {
                "id": key,
                "path": path,
                "folder": folder,
                "states": sorted(states),
            }
    return result


def folder_match(folder, path):
    return bool(path and (folder in parents(path) or path in parents(folder)))


def review_file(m, folder, record):
    path = m.path(record["path"])
    if folder["path"] not in parents(path):
        raise ValueError
    owner = record.get(m.entity) or {}
    rid = owner.get("id")
    destination = m.path(owner["path"]) if owner.get("path") else ""
    managed = []
    missing = False
    if rid and destination and not m.downloads.intersection(parents(destination)):
        if m.name == "radarr":
            managed = list(m.files(rid).values())
            missing = not managed
        else:
            tracks = m.name == "lidarr"
            parts = record.get("tracks" if tracks else "episodes") or []
            field = "trackFileId" if tracks else "episodeFileId"
            ids = {p[field] for p in parts if p.get(field)}
            managed = [f for f in m.files(rid).values() if f["id"] in ids]
            missing = bool(parts) and all(
                p.get("id") and p.get("hasFile") is False and not p.get(field)
                for p in parts
            )
    rejected = record.get("rejections") or []
    reason = next((r["reason"] for r in rejected if r.get("reason")), "")
    if m.key in reason or re.search(
        r"https?://|api.?key|password|token", reason, re.IGNORECASE
    ):
        reason = "Review the rejection in the manager."
    if folder["states"] or m.queue["total"] > len(m.queue["records"]):
        action = "Check queue first"
    elif managed:
        action = "Compare existing file"
    elif rejected:
        action = "Resolve rejection"
    elif (
        missing
        and not record.get("replaceExistingFiles")
        and not record.get("additionalFile")
    ):
        action = "Review manual import"
    else:
        action = "Verify assignment"
    return {
        "path": path,
        "destination": destination,
        "action": action,
        "quality": quality(record),
        "reason": reason[:450],
        "existing": [{"path": f["path"], "quality": f["quality"]} for f in managed],
    }


def download_view(name, key=None):
    config = configuration()
    if name not in config:
        raise NotFound("Manager is not configured.")
    try:
        manager = Manager(name, config[name])
        choices = folders(manager)
        if key is None:
            return {"folders": list(choices.values())}
        if key not in choices:
            raise NotFound("Folder changed. Refresh the download list.")
        folder = choices[key]
        records = manager.get(
            "manualimport", folder=folder["folder"], filterExistingFiles="false"
        )
        return {"files": [review_file(manager, folder, r) for r in records]}
    except NotFound:
        raise
    except Exception as exc:
        raise ServiceUnavailable(
            "Could not verify the download folder. Check the manager and path mappings."
        ) from exc
