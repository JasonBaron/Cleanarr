"""One scan and one deletion queue per single-process instance."""

import logging
import threading
from uuid import uuid4

from managers import ScanManagers, protected
from plexapi.exceptions import BadRequest as PlexBadRequest
from plexapi.exceptions import NotFound, PlexApiException, Unauthorized
from plexwrapper import PlexWrapper, can_delete, validate_key
from requests import RequestException
from werkzeug.exceptions import BadRequest, Conflict, Forbidden, HTTPException

logger = logging.getLogger(__name__)


class Job:
    def __init__(self, kind, total=0):
        self.id = uuid4().hex
        self.kind = kind
        self.total = total
        self.rows = []
        self.lock = threading.Lock()
        self.cancelled = threading.Event()
        self.running = True
        self.error = ""
        self.page = 0

    def snapshot(self, offset=0):
        with self.lock:
            return {
                "id": self.id,
                "kind": self.kind,
                "total": self.total,
                "running": self.running,
                "stopped": self.cancelled.is_set(),
                "error": self.error,
                "page": self.page,
                "rows": self.rows[offset:],
                "count": len(self.rows),
            }

    def run(self, task, *args):
        try:
            task(self, *args)
        except Unauthorized:
            self.error = "Plex rejected the configured token."
        except HTTPException as exc:
            self.error = exc.description
        except Exception as exc:  # noqa: BLE001 - never send raw worker exceptions to the browser
            logger.warning("Job failed (%s)", type(exc).__name__)
            self.error = "Plex request failed. Check the server, libraries and timeout, then rescan."
        finally:
            with self.lock:
                self.running = False


def scan(job):
    plex = PlexWrapper()
    managers = ScanManagers()
    seen = set()
    while not job.cancelled.is_set():
        items, more = plex.list_page(job.page + 1, samples=job.kind == "samples")
        for item in items:
            if job.cancelled.is_set():
                return
            managers.annotate(item)
        with job.lock:
            for item in items:
                if item["key"] not in seen:
                    job.rows.append(item)
                    seen.add(item["key"])
            job.page += 1
        if not more:
            break


def plan_batch(scan_job, scan_id, selections):
    """Resolve compact ID pairs against the exact server-side scan the user reviewed."""
    if not can_delete():
        raise Forbidden("Media deletion is disabled.")
    if (
        not scan_job
        or scan_job.id != scan_id
        or scan_job.kind == "delete"
        or scan_job.error
        or scan_job.cancelled.is_set()
    ):
        raise Conflict("Scan has changed or is incomplete. Rescan before deleting.")
    if not isinstance(selections, list) or not selections:
        raise BadRequest("Select at least one copy.")
    items = {item["key"]: item for item in scan_job.rows}
    selected = {}
    plan = []
    for pair in selections:
        if not isinstance(pair, list) or len(pair) != 2:
            raise BadRequest("Expected an item key and media ID.")
        key, mid = pair
        item = items.get(validate_key(key))
        if not item or type(mid) is not int or mid <= 0:
            raise BadRequest("Unknown item or media ID.")
        media = next((m for m in item["media"] if m["id"] == mid), None)
        ids = selected.setdefault(key, set())
        if not media or not media["parts"] or mid in ids:
            raise BadRequest("Invalid or repeated media selection.")
        if protected(item, media):
            raise Conflict(
                "Protected by a media manager. Resolve the import or upgrade there first."
            )
        ids.add(mid)
        if len(ids) >= item["versionCount"]:
            raise Conflict("Leave at least one copy of each title.")
        plan.append(
            {
                "content_key": key,
                "media_id": mid,
                "library_name": item["library"],
                "title": item["title"],
                "parts": media["parts"],
            }
        )
    return plan


def remove(job, entries):
    plex = PlexWrapper()
    for entry in entries:
        if job.cancelled.is_set():
            break
        key, mid = entry["content_key"], entry["media_id"]
        message = ""
        try:
            plex.delete_media(entry["library_name"], key, mid, entry["parts"])
        except HTTPException as exc:
            message = exc.description
        except NotFound:
            message = "Item no longer exists. Rescan to verify."
        except PlexBadRequest as exc:
            if str(exc).startswith("(403)"):
                message = "Plex denied deletion. Check Allow media deletion and file permissions."
            else:
                message = "Plex rejected the request. Review the item and permissions."
        except Unauthorized:
            raise
        except (PlexApiException, RequestException) as exc:
            # A lost response may follow a successful delete. Never replay it automatically.
            logger.warning("Unconfirmed Plex operation (%s)", type(exc).__name__)
            message = "Plex did not confirm deletion. Rescan before retrying."
        with job.lock:
            job.rows.append(
                {
                    "key": key,
                    "mediaId": mid,
                    "error": message,
                    "title": entry.get("title"),
                }
            )


class Queue:
    def __init__(self):
        self.lock = threading.Lock()
        self.current = None

    def start(self, kind, entries=None, scan_id=None):
        with self.lock:
            if self.current and self.current.running:
                if self.current.kind == kind and kind != "delete":
                    return self.current.snapshot()
                raise Conflict(
                    "A job is already running. Wait for it to finish or stop it first."
                )
            if kind == "delete":
                entries = plan_batch(self.current, scan_id, entries)
                job = Job(kind, len(entries))
                args = (remove, entries)
            elif kind in ("dupes", "samples"):
                job = Job(kind)
                args = (scan,)
            else:
                raise BadRequest("Unknown job type.")
            self.current = job
            threading.Thread(target=job.run, args=args, daemon=True).start()
            return job.snapshot()

    def stop(self, job_id):
        with self.lock:
            if not self.current or self.current.id != job_id:
                raise Conflict("Job has changed. Refresh the page.")
            if self.current.running:
                self.current.cancelled.set()
            return self.current.snapshot()


queue = Queue()
