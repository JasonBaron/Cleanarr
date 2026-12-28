# Upstream reports and regression checks

| Report | Change in this fork |
| --- | --- |
| [#155](https://github.com/se1exin/Cleanarr/issues/155) and [#67](https://github.com/se1exin/Cleanarr/issues/67), stalled deletions | One server-side queue processes copies sequentially. A local test injects a 403 at movie 103 and verifies that movie 250 is processed. A fixed cutoff was never established. |
| [PR #154](https://github.com/se1exin/Cleanarr/pull/154), runtime upgrades and batching | Closed upstream without a merge. This implementation uses one request at a time with per-copy results, cancellation, and browser reconnection. |
| [#102](https://github.com/se1exin/Cleanarr/issues/102) and [#144](https://github.com/se1exin/Cleanarr/issues/144), large libraries | Bound Plex reads, reuse one client per job, page the UI, and test 50,000 synthetic movie titles. Very large live TV libraries still need validation. |
| [#153](https://github.com/se1exin/Cleanarr/issues/153), corrupted state | Serialize updates and atomically replace db.json. Refuse to overwrite malformed data. |
| [PR #142](https://github.com/se1exin/Cleanarr/pull/142), external database support | Retain the local file format. No external database migration or multi-worker support. |
| [#148](https://github.com/se1exin/Cleanarr/issues/148), surprising selections | Display the selection rule and require explicit selection and review. |
| [#150](https://github.com/se1exin/Cleanarr/issues/150), permission errors | Surface a Plex 403 on the affected copy and continue processing other items. |

These are local changes. The linked reports remain under upstream control.
