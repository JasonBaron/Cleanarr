import hmac
import json
import os
import secrets

import requests
from database import Database
from downloads import download_view
from flask import Flask, Response, jsonify, request
from flask_wtf.csrf import CSRFError, CSRFProtect, generate_csrf
from jobs import queue
from managers import ScanManagers, configuration, manager_view
from plexapi.exceptions import PlexApiException, Unauthorized
from plexwrapper import PlexSession, PlexWrapper, libraries, validate_key
from werkzeug.exceptions import BadRequest, HTTPException

app = Flask(__name__)
# The single worker owns both the in-memory job queue and browser sessions.
app.config.update(
    MAX_CONTENT_LENGTH=8 * 1024 * 1024,
    SECRET_KEY=secrets.token_bytes(32),
    SESSION_COOKIE_NAME="__Host-cleanarr",
    SESSION_COOKIE_SECURE=True,
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Strict",
)


@app.before_request
def protect():
    if request.endpoint == "health":
        return None
    password = os.getenv("CLEANARR_PASSWORD", "")
    if not password:
        return jsonify(error="Set CLEANARR_PASSWORD to start Cleanarr."), 503
    auth = request.authorization
    if (
        not auth
        or auth.type != "basic"
        or auth.username != "cleanarr"
        or not hmac.compare_digest((auth.password or "").encode(), password.encode())
    ):
        return Response(
            status=401, headers={"WWW-Authenticate": 'Basic realm="Cleanarr"'}
        )
    if request.method not in ("GET", "HEAD", "OPTIONS") and (
        request.headers.get("Sec-Fetch-Site", "same-origin") != "same-origin"
        or not request.is_json
        or request.headers.get("X-Cleanarr") != "1"
    ):
        return jsonify(error="Expected a Cleanarr JSON request."), 403


# Authenticate before CSRF validation so unauthenticated requests still challenge.
CSRFProtect(app)


@app.errorhandler(CSRFError)
def invalid_csrf(_exc):
    return jsonify(
        error="Request verification failed. Refresh Cleanarr and try again."
    ), 403


@app.get("/server/csrf")
def csrf_token():
    return {"token": generate_csrf()}


@app.after_request
def headers(response):
    response.headers.update(
        {
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "same-origin",
            "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
        }
    )
    return response


@app.errorhandler(Exception)
def error(exc):
    if isinstance(exc, HTTPException):
        return jsonify(error=exc.description), exc.code
    # Plex exceptions can include sensitive URLs and response bodies.
    app.logger.warning("Request failed (%s)", type(exc).__name__)
    if isinstance(exc, json.JSONDecodeError):
        return jsonify(
            error="Invalid db.json. Back it up and restore a valid copy before scanning."
        ), 503
    if isinstance(exc, Unauthorized):
        return jsonify(error="Plex rejected the configured token."), 502
    if isinstance(exc, requests.Timeout):
        return jsonify(error="Plex timed out. Try a smaller PAGE_SIZE."), 504
    if isinstance(exc, (requests.RequestException, PlexApiException)):
        return jsonify(
            error="Plex request failed. Check server, library names and permissions."
        ), 502
    return jsonify(
        error="Cleanarr request failed. Check configuration and storage permissions."
    ), 500


def payload():
    data = request.get_json()
    if not isinstance(data, dict):
        raise BadRequest("Expected a JSON object.")
    return data


@app.get("/healthz")
def health():
    return {"status": "ok"}


@app.get("/")
def index():
    return app.send_static_file("index.html")


@app.get("/server/info")
def info():
    return {**PlexWrapper().get_server_info(), "managers": list(configuration())}


@app.get("/managers/<name>")
@app.get("/managers/<name>/files/<int:rid>")
def managers(name, rid=None):
    return manager_view(name, rid)


@app.get("/managers/<name>/downloads")
@app.get("/managers/<name>/downloads/<key>")
def downloads(name, key=None):
    return download_view(name, key)


@app.get("/server/thumbnail")
def thumbnail():
    key = validate_key(request.args.get("content_key"))
    # Only request the thumbnail of a numeric Plex key from the configured host.
    with PlexSession() as session:
        r = session.get(
            os.environ["PLEX_BASE_URL"].rstrip("/") + key + "/thumb",
            headers={"X-Plex-Token": os.environ["PLEX_TOKEN"]},
            timeout=10,
            stream=True,
        )
        with r:
            mime = r.headers.get("Content-Type", "").split(";")[0]
            if r.status_code != 200 or mime not in {
                "image/jpeg",
                "image/png",
                "image/webp",
            }:
                return "", 404
            limit = 8 * 1024 * 1024
            body = r.raw.read(limit + 1, decode_content=True)
            if len(body) > limit:
                return "", 413
            return Response(body, mimetype=mime)


@app.get("/content/dupes")
@app.get("/content/samples")
def content():
    page = request.args.get("page", "1")
    if not page.isascii() or not page.isdecimal() or len(page) > 7 or int(page) < 1:
        raise BadRequest("Page must be a positive integer.")
    rows, more = PlexWrapper().list_page(int(page), request.path.endswith("/samples"))
    managers = ScanManagers()
    for row in rows:
        managers.annotate(row)
    return jsonify(rows), {"X-Has-More": "1" if more else "0"}


@app.get("/server/deleted-sizes")
def totals():
    sizes = Database().totals()
    return {name: sizes.get(name, 0) for name in libraries()}


@app.get("/jobs")
def current_job():
    job = queue.current
    if not job:
        return {"job": None}
    offset = request.args.get("offset", 0, type=int)
    if request.args.get("id") != job.id:
        offset = 0
    return {"job": job.snapshot(max(0, offset))}


@app.post("/jobs")
def start_job():
    data = payload()
    return queue.start(data.get("kind"), data.get("entries"), data.get("scanId")), 202


@app.post("/jobs/stop")
def stop_job():
    return queue.stop(payload().get("id"))


@app.post("/content/ignore")
@app.post("/content/unignore")
def ignore():
    Database().ignore(
        validate_key(payload().get("content_key")), request.path == "/content/ignore"
    )
    return {"success": True}
