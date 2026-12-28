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
const all = { ...defaults, policy: "all" };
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

const individual = { ...defaults, policy: "individual" };
const balanced = { ...defaults, policy: "balanced" };
const metadata = {
  videoCodec: "hevc",
  videoFrameRate: "24p",
  videoResolution: "1080",
  audioCodec: "aac",
  container: "mkv",
  hdr: false,
  audioLanguages: ["eng"],
  subtitleLanguages: [],
};
test("one copy with a language warning does not hide other candidates", () => {
  const row = item(
    copy(1, { width: 2048 }),
    copy(2),
    copy(3, { audioLanguages: ["fra"] }),
  );
  assert.deepEqual(plan(row, defaults).suggestions, []);
  for (const s of [individual, balanced]) {
    const decision = plan(row, s);
    assert.deepEqual(decision.suggestions, ["a:2"]);
    assert.deepEqual(decision.reasons.get(3), ["Extra audio language"]);
  }
});
test("balanced only admits fully matched single-file ties", () => {
  const row = item(copy(1, metadata), copy(2, metadata));
  assert.deepEqual(plan(row, individual).suggestions, []);
  const result = plan(row, balanced);
  assert.deepEqual(result.suggestions, ["a:2"]);
  assert.match(result.reasons.get(2)[0], /unverified/);
  for (const diff of [
    { duration: 120001 },
    { audioLanguages: ["deu"] },
    { audioCodec: "ac3" },
    { videoCodec: "h264" },
    { hdr: true },
    { videoFrameRate: null },
    { subtitleLanguages: ["spa"] },
    {
      parts: [
        { file: "/2a", size: 500 },
        { file: "/2b", size: 500 },
      ],
    },
  ]) {
    assert.deepEqual(
      plan(item(row.media[0], copy(2, { ...metadata, ...diff })), balanced)
        .suggestions,
      [],
    );
  }
});
test("all policies respect HD fallback and whole-title safety checks", () => {
  const row = item(
    copy(1, { width: 3840, height: 2160 }),
    copy(2),
    copy(3, { width: 1280, height: 720 }),
  );
  for (const s of [defaults, individual, balanced, all]) {
    const settings = { ...s, keepHD: true };
    assert.deepEqual(plan(row, settings).suggestions, ["a:3"]);
    for (const badRow of [
      { ...row, changed: true },
      { ...row, ignored: true },
      item(...row.media, copy(4, { available: false })),
      item(...row.media, copy(4, { parts: copy(1).parts })),
    ])
      assert.deepEqual(plan(badRow, settings).suggestions, []);
  }
});
test("manager protection applies even to all eligible", () => {
  const row = item(
    copy(1, { management: { state: "download" } }),
    copy(2, { management: { state: "tracked" } }),
  );
  row.management = { hold: false };
  assert.deepEqual(plan(row, all).suggestions, []);
  row.media.reverse();
  assert.deepEqual(plan(row, all).suggestions, ["a:1"]);
  row.management = { hold: true, reason: "Import pending" };
  assert.deepEqual(plan(row, all).suggestions, []);
  assert.ok(plan(row, defaults).groupWarnings.includes("Import pending"));
});
