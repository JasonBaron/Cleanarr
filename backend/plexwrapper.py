import os
import re
from functools import cached_property
from urllib.parse import quote_plus, urlsplit

import requests
from database import Database, state_lock
from managers import ScanManagers, protected
from plexapi.server import PlexServer
from werkzeug.exceptions import BadRequest, Conflict, Forbidden, ServiceUnavailable


def libraries():
    return list(
        dict.fromkeys(
            name.strip()
            for name in os.getenv("LIBRARY_NAMES", "Movies").split(";")
            if name.strip()
        )
    )


def can_delete():
    return os.getenv("ALLOW_DELETE") == "1"


def validate_key(key):
    if not isinstance(key, str) or not re.fullmatch(r"/library/metadata/[0-9]+", key):
        raise BadRequest("Invalid Plex item key.")
    return key


class PlexSession(requests.Session):
    def request(self, method, url, **kwargs):
        # The Plex token must never follow a redirect to another endpoint.
        kwargs["allow_redirects"] = False
        return super().request(method, url, **kwargs)


def media_info(media):
    return {
        "id": media.id,
        "width": media.width,
        "height": media.height,
        "videoCodec": media.videoCodec,
        "videoResolution": media.videoResolution,
        "videoFrameRate": media.videoFrameRate,
        "audioCodec": media.audioCodec,
        "audioChannels": media.audioChannels,
        "bitrate": media.bitrate,
        "duration": media.duration,
        "container": media.container,
        "parts": [{"id": p.id, "file": p.file, "size": p.size} for p in media.parts],
    }


def web_url(baseurl):
    value = (os.getenv("PLEX_WEB_URL", "").strip() or baseurl).rstrip("/")
    try:
        url = urlsplit(value)
        if (
            url.scheme in ("http", "https")
            and url.hostname
            and url.username is None
            and not url.query
            and not url.fragment
            and not re.search(r"[\s\\?#]", value)
            and url.port != 0
        ):
            return value
    except ValueError:
        pass
    raise ServiceUnavailable("Use an HTTP or HTTPS base URL for PLEX_WEB_URL.")


def stream_details(media):
    parts = media.findall("Part")
    video = media.findall("./Part/Stream[@streamType='1']")

    def languages(kind):
        return sorted(
            {
                s.get("languageCode")
                for s in media.findall(f"./Part/Stream[@streamType='{kind}']")
                if s.get("languageCode") not in (None, "", "und")
            }
        )

    return {
        "available": bool(parts)
        and all(p.get("exists") == "1" and p.get("accessible") == "1" for p in parts),
        "videoKnown": bool(video),
        "hdr": any(
            s.get("colorTrc") in ("smpte2084", "arib-std-b67")
            or s.get("DOVIPresent") == "1"
            or "HDR" in s.get("displayTitle", "")
            for s in video
        ),
        "audioLanguages": languages(2),
        "subtitleLanguages": languages(3),
    }


class PlexWrapper:
    def __init__(self):
        self.baseurl = os.getenv("PLEX_BASE_URL", "").rstrip("/")
        token = os.getenv("PLEX_TOKEN", "")
        url = urlsplit(self.baseurl)
        if (
            url.scheme not in ("http", "https")
            or not url.hostname
            or url.username is not None
            or url.query
            or url.fragment
            or not token
            or not libraries()
        ):
            raise ServiceUnavailable(
                "Configure PLEX_BASE_URL, PLEX_TOKEN and LIBRARY_NAMES."
            )
        self.weburl = web_url(self.baseurl)
        self.timeout = max(1, int(os.getenv("PLEX_TIMEOUT", "60")))
        self.page_size = min(500, max(1, int(os.getenv("PAGE_SIZE", "50"))))
        self.session = PlexSession()
        self.plex = PlexServer(
            self.baseurl, token, session=self.session, timeout=self.timeout
        )
        self.db = Database()
        self.finished = set()

    @cached_property
    def sections(self):
        sections = [self.plex.library.section(title=name) for name in libraries()]
        if any(s.title != name for s, name in zip(sections, libraries())):
            raise BadRequest("Match the configured Plex library names exactly.")
        return sections

    def get_server_info(self):
        return {
            "name": self.plex.friendlyName,
            "url": self.weburl + "/web/index.html",
            "libraries": libraries(),
            "allowDelete": can_delete(),
        }

    def list_page(self, page, samples=False):
        items = []
        more = False
        ignored = self.db.ignored()
        for section in self.sections:
            if section.type not in ("movie", "show") or (
                page > 1 and section.key in self.finished
            ):
                continue
            kind = "episode" if section.type == "show" else "movie"
            result = section.search(
                libtype=kind,
                container_start=(page - 1) * self.page_size,
                container_size=self.page_size,
                maxresults=self.page_size,
                **({} if samples else {"duplicate": True}),
            )
            # A page can contain zero matches after filtering. Advance using raw Plex rows.
            total = getattr(result, "totalSize", None)
            if len(result) == self.page_size and (
                total is None or page * self.page_size < total
            ):
                more = True
            else:
                self.finished.add(section.key)
            for item in result:
                if item.TYPE != kind:
                    continue
                versions = item.media
                if samples:
                    versions = [m for m in versions if 0 < (m.duration or 0) < 300_000]
                elif len(versions) < 2:
                    continue
                if not versions:
                    continue
                row = {
                    "library": section.title,
                    "key": item.key,
                    "title": item.title,
                    "contentType": kind,
                    "year": vars(item).get("year"),
                    "ignored": item.key in ignored,
                    "url": (
                        f"{self.weburl}/web/index.html#!/server/{self.plex.machineIdentifier}"
                        f"/details?key={quote_plus(item.key)}"
                    ),
                    "versionCount": len(item.media),
                    "media": [media_info(m) for m in versions],
                }
                if kind == "episode":
                    row.update(
                        seriesTitle=item.grandparentTitle,
                        seasonEpisode=item.seasonEpisode,
                    )
                items.append(row)
        if not samples:
            self.add_details(items)
        return items, more

    def add_details(self, items):
        # Section listings omit tracks and file checks. Fetch in bounded batches.
        for start in range(0, len(items), 50):
            batch = items[start : start + 50]
            ids = ",".join(validate_key(row["key"]).split("/")[-1] for row in batch)
            xml = self.plex.query("/library/metadata/" + ids, params={"checkFiles": 1})
            videos = {v.get("key"): v for v in xml.findall("Video")}
            for row in batch:
                video = videos.get(row["key"])
                versions = (
                    {}
                    if video is None
                    else {m.get("id"): m for m in video.findall("Media")}
                )
                row["changed"] = set(versions) != {str(m["id"]) for m in row["media"]}
                for copy in row["media"]:
                    media = versions.get(str(copy["id"]))
                    if media is None or [
                        (p.get("id"), p.get("file"), p.get("size"))
                        for p in media.findall("Part")
                    ] != [
                        (str(p["id"]), p["file"], str(p["size"])) for p in copy["parts"]
                    ]:
                        row["changed"] = True
                        copy["available"] = False
                        continue
                    copy.update(stream_details(media))

    def delete_media(self, library, key, media_id, parts):
        if not can_delete():
            raise Forbidden("Media deletion is disabled.")
        validate_key(key)
        if library not in libraries() or type(media_id) is not int or media_id <= 0:
            raise BadRequest("Invalid library or media ID.")
        # Serialize revalidation, Plex deletion and the local accounting update.
        with state_lock:
            if key in self.db.ignored():
                raise Conflict("Unignore this item before deleting a copy.")
            section = next(s for s in self.sections if s.title == library)
            item = self.plex.fetchItem(key + "?checkFiles=1")
            if (
                item.key != key
                or item.TYPE not in ("movie", "episode")
                or str(item.librarySectionID) != str(section.key)
            ):
                raise Conflict("Plex item changed or belongs to a different library.")
            targets = [m for m in item.media if m.id == media_id]
            if (
                len(targets) != 1
                or not parts
                or media_info(targets[0])["parts"] != parts
            ):
                raise Conflict(
                    "Media changed since the scan. Refresh and review the files."
                )
            if not all(p.exists and p.accessible for p in targets[0].parts):
                raise Conflict("Plex cannot access this copy. Rescan before removal.")
            files = {p.file for p in targets[0].parts}
            if not all(files) or any(
                p.file in files for m in item.media if m.id != media_id for p in m.parts
            ):
                raise Conflict("Cannot remove an unknown or shared file.")
            if not any(
                m.id != media_id
                and m.parts
                and all(p.exists and p.accessible and p.file for p in m.parts)
                for m in item.media
            ):
                raise Conflict(
                    "Plex must confirm another accessible copy before deletion."
                )
            managers = ScanManagers()
            if managers.config:
                row = {
                    "contentType": item.TYPE,
                    "media": [media_info(m) for m in item.media],
                }
                managers.annotate(row)
                if protected(row, next(m for m in row["media"] if m["id"] == media_id)):
                    raise Conflict("Manager protection changed. Rescan before removal.")
            size = sum(p.size or 0 for p in targets[0].parts)
            targets[0].delete()
            try:
                self.db.record(library, size)
            except OSError:
                raise ServiceUnavailable(
                    "Plex deleted the copy but the size log failed. Refresh now."
                )
