"""Plex HTTP fixtures. No network access or real credentials."""

import re
import time
from urllib.parse import parse_qs, urlsplit

from requests import Response


class FakePlex:
    def __init__(self, count=250, delay=0):
        self.count = count
        self.delay = delay
        self.deleted = []
        self.requests = []
        self.fail = {103}
        self.accessible = True
        self.shared = False
        self.missing = False
        self.single = set()

    def video(self, n, tv=False):
        kind = "episode" if tv else "movie"
        section = 2 if tv else 1
        name = [
            "Northern Lights",
            "A Long Way Home",
            "Parallel Lines",
            "Night Crossing",
        ][(n - 1) % 4]
        s = (
            f'<Video key="/library/metadata/{n}" ratingKey="{n}" type="{kind}" title="{name} {n}" '
            f'year="2024" librarySectionID="{section}" parentIndex="1" index="3" grandparentTitle="Wild Coast">'
        )
        for idx in (1, 2):
            if idx == 2 and (n in self.deleted or n in self.single):
                continue
            mid = n * 10 + idx
            width = 3840 if idx == 1 else 1920
            height = 2160 if idx == 1 else 1080
            size = 9000000000 if idx == 1 else 3000000000
            duration = 80000 if idx == 2 and (n == 2 or tv) else 6000000
            path = f"/media/{name} {n}/film-{1 if self.shared else idx}.mkv"
            status = int(self.accessible)
            s += (
                f'<Media id="{mid}" width="{width}" height="{height}" videoCodec="hevc" audioCodec="aac" '
                f'audioChannels="6" bitrate="12450" duration="{duration}" videoFrameRate="24p">'
                f'<Part id="{mid}" file="{path}" size="{size}" exists="{status}" accessible="{status}">'
                '<Stream streamType="1" colorTrc="bt709"/><Stream streamType="2" languageCode="eng"/></Part></Media>'
            )
        return s + "</Video>"

    def send(self, request, **kwargs):
        url = urlsplit(request.url)
        assert url.hostname == "fixture.invalid", "Only the fake server is allowed"
        self.requests.append((request.method, url.path))
        resp = Response()
        resp.url = request.url
        resp.request = request
        resp.status_code = 200
        resp.encoding = "utf-8"
        data = self.dispatch(request, url, resp)
        resp._content = data.encode()
        resp._content_consumed = True
        return resp

    def dispatch(self, request, url, resp):
        path = url.path
        params = parse_qs(url.query)
        if path in ("/", "/library"):
            return '<MediaContainer friendlyName="Test cinema" machineIdentifier="fixture" allowMediaDeletion="1"/>'
        if path == "/library/sections":
            return (
                '<MediaContainer><Directory key="1" type="movie" title="Movies"/>'
                '<Directory key="2" type="show" title="TV Shows"/></MediaContainer>'
            )
        if path.startswith("/library/sections/"):
            tv = path.startswith("/library/sections/2/")
            typ = "episode" if tv else "movie"
            if "includeMeta" in params:
                return (
                    f'<MediaContainer><Meta><Type type="{typ}"><Field key="duplicate" type="boolean"/>'
                    '</Type><FieldType type="boolean"><Operator key="="/></FieldType></Meta></MediaContainer>'
                )
            assert params["type"] == (["4"] if tv else ["1"])
            start = int(request.headers["X-Plex-Container-Start"])
            size = int(request.headers["X-Plex-Container-Size"])
            ids = [900001] if tv else list(range(1, self.count + 1))
            if "duplicate" in params:
                ids = [i for i in ids if i not in self.deleted]
            rows = ids[start : start + size]
            return (
                f'<MediaContainer size="{len(rows)}" offset="{start}" totalSize="{len(ids)}" librarySectionID="{2 if tv else 1}">'
                + "".join(self.video(i, tv) for i in rows)
                + "</MediaContainer>"
            )
        if path.endswith("/thumb"):
            resp.status_code = 404
            return ""
        if "," in path and path.startswith("/library/metadata/"):
            assert params["checkFiles"] == ["1"]
            ids = path.split("/")[-1].split(",")
            return (
                "<MediaContainer>"
                + "".join(self.video(int(i), i == "900001") for i in ids)
                + "</MediaContainer>"
            )
        match = re.fullmatch(r"/library/metadata/(\d+)(?:/media/(\d+))?", path)
        assert match, path
        n = int(match[1])
        if request.method == "DELETE":
            assert int(match[2]) == 10 * n + 2
            time.sleep(self.delay)
            if n in self.fail:
                resp.status_code = 403
                return "forbidden"
            self.deleted.append(n)
            return ""
        assert params.get("checkFiles") == ["1"]
        return (
            f'<MediaContainer size="1" librarySectionID="{2 if n == 900001 else 1}">'
            + self.video(n, n == 900001)
            + "</MediaContainer>"
        )
