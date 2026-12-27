import test from "node:test";
import assert from "node:assert/strict";
import { defaults, plan } from "../frontend/src/rules.ts";
const copy = (id, changes = {}) => ({
  id,
  width: 1920,
  height: 1080,
  bitrate: 2000,
  videoKnown: true,
  available: true,
  duration: 120000,
  audioChannels: 2,
  parts: [{ file: "/movie/" + id, size: 1000 }],
  ...changes,
});
const item = (...media) => ({ key: "a", versionCount: media.length, media });
const all = { ...defaults, skip: false };
test("ties are flagged, stable and optionally prefer shallower paths", () => {
  const row = item(copy(1), copy(2, { parts: [{ file: "/2", size: 1000 }] }));
  assert.deepEqual(plan(row, defaults).suggestions, []);
  assert.deepEqual(plan(row, all).suggestions, ["a:2"]);
  assert.deepEqual(plan(row, { ...all, shallow: true }).suggestions, ["a:1"]);
});
test("alternative keeper priorities and 4K fallback", () => {
  const row = item(
    copy(1, { width: 3840 }),
    copy(2, { bitrate: 5000, parts: [{ file: "/2", size: 2000 }] }),
  );
  assert.deepEqual(plan(row, all).suggestions, ["a:2"]);
  for (const rule of ["largest", "bitrate"])
    assert.deepEqual(plan(row, { ...all, rule }).suggestions, ["a:1"]);
  assert.deepEqual(plan(row, { ...all, keepHD: true }).suggestions, []);
  for (const rule of ["hdr", "hevc", "pixels"])
    assert.equal(
      plan(
        item(copy(1), copy(2, { hdr: true, videoCodec: "hevc", height: 1200 })),
        { ...all, rule },
      ).keep[0].id,
      2,
    );
});
test("skip tradeoffs and never auto-select changed, missing, shared or ignored groups", () => {
  const row = item(copy(1, { width: 2048 }), copy(2));
  assert.deepEqual(plan(row, defaults).suggestions, ["a:2"]);
  for (const change of [
    { duration: 800 },
    { audioLanguages: ["deu"] },
    { subtitleLanguages: ["eng"] },
    { hdr: true },
    { audioChannels: 6 },
    { bitrate: 7000 },
    { videoKnown: false },
  ]) {
    assert.deepEqual(
      plan(item(row.media[0], copy(2, change)), defaults).suggestions,
      [],
    );
  }
  for (const x of [
    { ...row, changed: true },
    { ...row, ignored: true },
    item(copy(1), copy(2, { available: false })),
    item(copy(1), copy(2, { parts: copy(1).parts })),
    item(copy(1)),
  ])
    assert.deepEqual(plan(x, all).suggestions, []);
});

test("use Plex resolution labels for cropped and narrow releases", () => {
  const row = item(
    copy(1, { videoResolution: "4k", width: 3584, height: 2160 }),
    copy(2, { videoResolution: "1080", width: 1440 }),
  );
  assert.deepEqual(plan(row, defaults).warnings, ["HD fallback"]);
  assert.deepEqual(plan(row, { ...all, keepHD: true }).suggestions, []);
});
