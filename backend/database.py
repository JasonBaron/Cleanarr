"""Keep the upstream TinyDB file format. One process, serialized writes."""

import json
import os
import tempfile
import threading
from contextlib import contextmanager
from pathlib import Path

state_lock = threading.RLock()


class Database:
    def __init__(self):
        self.path = Path(os.getenv("CONFIG_DIR", ".")) / "db.json"

    def read(self):
        with state_lock:
            if not self.path.exists():
                return {}
            return json.loads(self.path.read_text(encoding="utf-8") or "{}")

    @contextmanager
    def update(self):
        with state_lock:
            data = self.read()
            yield data
            with tempfile.NamedTemporaryFile(
                "w", dir=self.path.parent, delete=False
            ) as tmp:
                try:
                    json.dump(data, tmp)
                    tmp.flush()
                    os.fsync(tmp.fileno())
                    os.replace(tmp.name, self.path)
                finally:
                    Path(tmp.name).unlink(missing_ok=True)

    def ignored(self):
        return {row["key"] for row in self.read().get("ignored", {}).values()}

    def ignore(self, key, enabled):
        with self.update() as data:
            table = data.setdefault("ignored", {})
            matches = [k for k, row in table.items() if row["key"] == key]
            if enabled and not matches:
                table[str(max(map(int, table), default=0) + 1)] = {"key": key}
            if not enabled:
                for k in matches:
                    del table[k]

    def totals(self):
        return self.read().get("_default", {}).get("1", {})

    def record(self, library, size):
        with self.update() as data:
            totals = data.setdefault("_default", {}).setdefault("1", {})
            totals[library] = totals.get(library, 0) + size
