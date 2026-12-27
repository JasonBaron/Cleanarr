"""Optional synthetic scale check. Run with PYTHONPATH=backend python tests/scale.py."""

import os
import tempfile
import time
from unittest.mock import patch

from fake_plex import FakePlex
from jobs import Job, scan

if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as temp:
        os.environ.update(
            PLEX_BASE_URL="http://fixture.invalid",
            PLEX_TOKEN="fixture",
            LIBRARY_NAMES="Movies",
            CONFIG_DIR=temp,
            PAGE_SIZE="100",
        )
        fixture = FakePlex(count=50000)
        start = time.perf_counter()
        job = Job("dupes")
        with patch("requests.Session.send", side_effect=fixture.send):
            job.run(scan)
        print(
            f"{job.page} pages, {len(fixture.requests)} requests, {len(job.rows)} titles in {time.perf_counter() - start:.1f}s"
        )
        if len(job.rows) != 50000 or job.error:
            raise RuntimeError(job.error or "Incomplete scan")
