# Cleanarr

Review duplicate copies and short videos in Plex movie and TV libraries. This fork of [se1exin/Cleanarr](https://github.com/se1exin/Cleanarr) starts from v2.5.2 and keeps the [MIT license](LICENSE.md). Build this branch locally. The original Docker Hub image contains the earlier implementation.

## Try it without Plex

Docker with Compose and Make are enough. No token or media mount is needed for the demo.

```sh
git clone --branch modernize/runtime-and-plex https://github.com/JasonBaron/Cleanarr.git
cd Cleanarr
make test
make demo
```

Open [the demo](http://127.0.0.1:15055) with username `cleanarr` and password `demo`. The demo uses synthetic Plex responses, 250 movies and one episode. In **Settings**, choose **All eligible** under **Bulk suggestions** for this synthetic test and save. Select **Movies**, then **Select all suggested**, then **Review (250)**. The demo deliberately rejects the 103rd movie. Expect 249 confirmed and one failed after the queue finishes. Refresh during the run to reconnect. Stop with Ctrl-C to discard the test data.

`make scale` runs a 50,000-title fixture with networking disabled. `make scan` runs the local Trivy CLI against the built image. The fixture measures local parsing and indexing. Real Plex response times will vary.

## Connect to Plex in review mode

```sh
umask 077
cp -n .env.template .env
vi .env
docker compose up -d --build
docker compose ps
```

Open [Cleanarr](http://127.0.0.1:5055) with username `cleanarr` and your own password. Keep the loopback binding. Use a trusted TLS reverse proxy if you need remote access. HTTP Basic credentials require transport protection. The health check at `/healthz` only checks that the web service responds.

| Setting | Meaning |
| --- | --- |
| PLEX_WEB_URL | Optional browser-facing base URL, e.g. `https://plex.example.org`. Leave off `/web/index.html`. Defaults to the API base. Only browser links use this override. |
| PLEX_BASE_URL | Direct Plex URL reachable **from the container**. Use a valid certificate for HTTPS. Redirects and the old TLS bypass are disabled. |
| PLEX_TOKEN | [Plex access token](https://support.plex.tv/articles/204059436-finding-an-authentication-token-x-plex-token/). Keep it out of Git and logs. |
| LIBRARY_NAMES | Exact Plex library names separated by semicolons. Use only the libraries you want scanned. Defaults to Movies. |
| CLEANARR_PASSWORD | Required password for the Cleanarr dashboard. Use a unique strong value. |
| ALLOW_DELETE | Defaults to 0. Review, select, ignore and unignore are available. Setting 1 enables permanent deletion through Plex. |
| PAGE_SIZE | Titles per Plex request per library. Default 50, maximum 500. |
| PLEX_TIMEOUT | Plex request timeout in seconds. Default 60. |

Use `docker compose logs --tail=100 cleanarr` to check startup. Stop with `docker compose down`. This preserves the named config volume.

## Reviewing a library

- **Duplicates** uses Plex's duplicate flag and requires multiple versions. **Samples** shows versions with a known duration under five minutes, including legitimate shorts. A single copy is protected.
- Search title or path, filter by library and inspect the file paths, sizes, runtimes and codecs. Settings saves 10, 25, 50 or 100 rows per page for both views in this browser. Plex fetch size stays independent. Changing filters clears the selection.
- **Select all suggested** spans every matching page. It prefers the widest version, then the most bytes across all parts, then Plex order. Settings also offers pixel count, bitrate, file size, HDR or HEVC priorities, fewer folders on ties, and a 1080p fallback alongside a 4K keeper using Plex resolution labels and frame dimensions. Changing rules clears the selection. Nothing starts selected.
- Use **?** beside each dropdown to see the tradeoffs. The keep and bulk guides estimate each choice independently across the matching pages. **?** beside the estimate explains selected size, lifetime removals and actual disk space. Each estimate adds up file sizes reported by Plex. Shared storage, trash and snapshots can reduce the space you recover.
- **Bulk suggestions** shows a count and estimated size for the current filtered view. **Strict** (default) skips an entire title on any warning. **Per copy** only skips versions with warnings, while group warnings still hold back the title. **Balanced** also includes single-file ranking ties when sizes, runtime, video and audio metadata, container and language lists match. It does not compare file contents. **All eligible** includes copies with quality or language warnings. Saved settings from the previous checkbox map to Strict or All eligible.
- Review ties, differences over one minute, higher bitrate or height, HD fallbacks, HDR, audio channels and language codes missing from the preferred copy, and incomplete metadata. Plex metadata cannot establish identical files, track contents or editions. Use **Flagged only** and compare paths in **Review**. Manual selections can override preferences.
- Duplicate scans request tracks and availability from Plex in batches of up to 50 titles. Changed groups, unavailable files or shared paths within a group prevent bulk selection for that title even with flag filtering off. A file check reflects the instant of the scan. The server rechecks availability at deletion. Settings cannot enable deletion.
- Test the selection rules with `node --test tests/rules.mjs` on Node 24 or newer.
- The queue takes a snapshot of your selection and rechecks the Plex item, library, media ID and file list before each deletion. It refuses ignored items, shared paths and deletion without another copy whose parts Plex reports as present and accessible. It sends requests to Plex only. It never deletes a local path directly.
- To test actual deletion, use a disposable library and verified backups first. Plex must allow media deletion. Set `ALLOW_DELETE=1` and recreate with `docker compose up -d`. Plex deletion can permanently remove files. Set it back to 0 and recreate to return to review mode.
- Close the browser or reload to reconnect to a running job. Use **Stop** to stop after the current operation. A failed request can have an uncertain outcome. Rescan before retrying. No failed deletion is replayed automatically.

## Moving from v2.5.2

Use a **separate** Compose project and config volume for the trial. The container listens on 8080 instead of 80. One Gunicorn process uses six threads and runs as UID/GID 10001. If testing existing data, stop the old writer before backing up its `/config/db.json`. Give the new instance a writable copy in a separate directory. It uses the legacy TinyDB JSON shape for ignored keys and per-library totals. A malformed file is preserved and must be repaired or restored from backup.

Run only one instance and one Gunicorn worker per config directory. Job state is held in memory and one job can run at a time. Restarting the container clears the job and its results. Rescan to reconcile Plex after any interruption. The dashboard and CLI report use the configured server. The previous interactive CLI was replaced with a [read-only listing](backend/README.md). The old arbitrary URL proxy and direct delete endpoint are removed.

## Development

Python 3.14, Flask, Gunicorn and PlexAPI serve a React 19 / TypeScript / Vite UI. The Node build stage stays out of the runtime image. Dependency refreshes should include both lockfiles and a new image scan.

```sh
uv venv --python 3.14
uv pip sync backend/requirements.txt
PYTHONPATH=backend .venv/bin/python -m unittest discover -s tests -v
(cd frontend && npm ci --ignore-scripts && npm run build && npm audit)
```

To refresh Python dependencies, use `uv pip compile --python-version 3.14 --upgrade --generate-hashes -o backend/requirements.txt backend/requirements.in`. For fresh base packages, rebuild with `docker build --pull --no-cache -t local/cleanarr:dev .`.

See the [upstream issue notes](docs/upstream.md) for the failure cases behind the changes.
