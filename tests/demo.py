"""Local demo only. Replace all Requests transport with synthetic Plex responses."""

import os
from unittest.mock import patch

from fake_plex import FakePlex
from main import app

__all__ = ["app"]

os.environ.update(
    PLEX_BASE_URL="http://fixture.invalid",
    PLEX_TOKEN="fixture-only",
    CLEANARR_PASSWORD="demo",
    LIBRARY_NAMES="Movies;TV Shows",
    ALLOW_DELETE="1",
    PAGE_SIZE="50",
)

fixture = FakePlex(delay=0.025)
transport = patch("requests.Session.send", side_effect=fixture.send)
transport.start()
