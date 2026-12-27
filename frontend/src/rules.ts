import { eligible, identity, size } from "./api.ts";
import type { Item, Copy } from "./api.ts";

export const rules = {
  width: "Widest, then largest file",
  pixels: "Most pixels, then highest bitrate",
  bitrate: "Highest bitrate, then widest",
  largest: "Largest file, then widest",
  hdr: "Widest, then HDR, then largest file",
  hevc: "Widest, then HEVC, then largest file",
};
export const policies = {
  strict: "Strict",
  individual: "Per copy",
  balanced: "Balanced",
  all: "All eligible",
};
export type Policy = keyof typeof policies;
export type Settings = {
  pageSize: number;
  rule: keyof typeof rules;
  shallow: boolean;
  keepHD: boolean;
  policy: Policy;
};
export const defaults: Settings = {
  pageSize: 25,
  rule: "width",
  shallow: false,
  keepHD: false,
  policy: "strict",
};
export const sizes = [10, 25, 50, 100];
export const storageKey = "cleanarr.review.v1";
export function loadSettings(): Settings {
  try {
    const s = JSON.parse(localStorage.getItem(storageKey) || "null");
    // Preserve saved decisions from the original skip-flagged checkbox.
    if (s && s.policy === undefined && typeof s.skip === "boolean")
      s.policy = s.skip ? "strict" : "all";
    if (
      s &&
      sizes.includes(s.pageSize) &&
      Object.hasOwn(rules, s.rule) &&
      typeof s.rule === "string" &&
      typeof s.policy === "string" &&
      Object.hasOwn(policies, s.policy) &&
      ["shallow", "keepHD"].every((key) => typeof s[key] === "boolean")
    )
      return s;
  } catch {
    /* Private browsing can disable storage. */
  }
  return defaults;
}
function score(c: Copy, rule: Settings["rule"]) {
  const w = c.width || 0,
    b = c.bitrate || 0,
    s = size(c);
  switch (rule) {
    case "pixels":
      return [w * (c.height || 0), b, s];
    case "bitrate":
      return [b, w, s];
    case "largest":
      return [s, w];
    case "hdr":
      return [w, Number(!!c.hdr), s];
    case "hevc":
      return [w, Number(c.videoCodec === "hevc"), s];
    default:
      return [w, s];
  }
}
function compare(a: Copy, b: Copy, rule: Settings["rule"]) {
  const right = score(b, rule);
  return (
    score(a, rule)
      .map((x, i) => right[i] - x)
      .find((x) => x !== 0) ?? 0
  );
}
const depth = (c: Copy) => c.parts[0]?.file?.split("/").length ?? Infinity;
const hd = (c: Copy) =>
  c.videoResolution === "1080" ||
  c.height === 1080 ||
  (c.width >= 1800 && c.width < 2100);
const uhd = (c: Copy) =>
  c.videoResolution === "4k" || c.height >= 2160 || c.width >= 3800;
// Plex metadata can suggest a match, but cannot establish file identity.
function matchingMetadata(a: Copy, b: Copy) {
  const keys = [
    "width",
    "height",
    "duration",
    "videoCodec",
    "videoFrameRate",
    "videoResolution",
    "audioCodec",
    "audioChannels",
    "container",
    "bitrate",
  ] as const;
  return (
    a.parts.length === 1 &&
    b.parts.length === 1 &&
    size(a) === size(b) &&
    keys.every((key) => !!a[key] && a[key] === b[key]) &&
    typeof a.hdr === "boolean" &&
    a.hdr === b.hdr &&
    (["audioLanguages", "subtitleLanguages"] as const).every((key) => {
      const left = a[key],
        right = b[key];
      return (
        left &&
        right &&
        left.length === right.length &&
        left.every((v, i) => v === right[i])
      );
    })
  );
}
export function plan(item: Item, s: Settings) {
  const warnings = new Set<string>();
  const sorted = [...item.media].sort(
    (a, b) => compare(a, b, s.rule) || (s.shallow ? depth(a) - depth(b) : 0),
  );
  const first = sorted[0];
  const hdCopy =
    s.keepHD && first && uhd(first)
      ? sorted.find((c) => c !== first && hd(c))
      : undefined;
  const keep = sorted.filter((c) => c === first || c === hdCopy);
  const candidates = sorted.filter((c) => !keep.includes(c));
  const files = sorted.flatMap((c) => c.parts.map((p) => p.file));
  const shared = files.length !== new Set(files).size;
  const unavailable = sorted.some(
    (c) =>
      !c.available || !c.id || !c.parts.length || c.parts.some((p) => !p.file),
  );
  if (item.management?.hold) warnings.add(item.management.reason);
  if (
    item.management &&
    first &&
    first.management?.state !== "tracked" &&
    sorted.some((c) => c.management?.state === "tracked")
  )
    warnings.add(
      "Preferred copy differs from the managed file. Compare before importing.",
    );
  if (item.changed) warnings.add("Scan changed, rescan");
  if (shared) warnings.add("Shared path");
  if (unavailable) warnings.add("File unavailable or unverified");
  if (
    sorted.some(
      (c) =>
        !c.videoKnown ||
        !c.width ||
        !c.height ||
        !c.bitrate ||
        !c.duration ||
        !c.audioChannels ||
        !size(c),
    )
  )
    warnings.add("Incomplete metadata");
  const groupWarnings = [...warnings];
  const reasons = new Map<number, string[]>();
  const blocked = shared || unavailable || item.changed || item.ignored;
  const suggestions: string[] = [];
  for (const c of candidates) {
    const flags: string[] = [];
    const k = hdCopy && hd(c) ? hdCopy : first;
    if (compare(k, c, s.rule) === 0) flags.push("Ranking tie");
    if (Math.abs(c.duration - k.duration) > 60000)
      flags.push("Runtime differs by over 1 min");
    if (c.audioChannels > k.audioChannels) flags.push("More audio channels");
    if (c.bitrate > k.bitrate) flags.push("Higher bitrate");
    if (c.height > k.height) flags.push("Taller frame");
    if (c.hdr && !k.hdr) flags.push("HDR loss");
    if (hd(c) && uhd(k)) flags.push("HD fallback");
    if (c.audioLanguages?.some((x) => !k.audioLanguages?.includes(x)))
      flags.push("Extra audio language");
    if (c.subtitleLanguages?.some((x) => !k.subtitleLanguages?.includes(x)))
      flags.push("Extra subtitle language");
    const matched =
      flags.length === 1 &&
      flags[0] === "Ranking tie" &&
      matchingMetadata(c, k);
    if (matched) flags[0] = "Matching metadata, contents unverified";
    reasons.set(c.id, flags);
    for (const flag of flags) warnings.add(flag);
    if (
      !blocked &&
      eligible(item, c) &&
      (s.policy === "all" ||
        (!groupWarnings.length &&
          (!flags.length || (s.policy === "balanced" && matched))))
    ) {
      suggestions.push(identity(item, c));
    }
  }
  return {
    keep,
    reasons,
    groupWarnings,
    warnings: [...warnings],
    suggestions: s.policy === "strict" && warnings.size ? [] : suggestions,
  };
}
export function description(c: Copy) {
  return [
    c.width && c.height ? c.width + " × " + c.height : c.videoResolution,
    c.videoCodec,
    c.hdr ? "HDR" : null,
    c.videoFrameRate,
    c.bitrate && (c.bitrate / 1000).toFixed(1) + " Mbps",
    c.audioCodec,
    c.audioChannels && c.audioChannels + " ch",
    c.duration &&
      Math.floor(c.duration / 60000) +
        "m " +
        Math.floor((c.duration / 1000) % 60) +
        "s",
    c.audioLanguages?.length ? "Audio " + c.audioLanguages.join(", ") : null,
    c.subtitleLanguages?.length
      ? "Subs " + c.subtitleLanguages.join(", ")
      : null,
    c.available === false ? "Unavailable" : null,
  ]
    .filter(Boolean)
    .join(" · ");
}
