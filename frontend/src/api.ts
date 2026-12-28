export interface Part {
  id: number;
  file: string;
  size: number;
}
export interface Copy {
  management?: {
    state: "tracked" | "untracked" | "download";
    queued: string[];
    owners: number[];
    owner?: string;
    profile?: string;
    quality?: string;
    monitored?: boolean;
    cutoff?: boolean;
  };
  id: number;
  width: number;
  height: number;
  container?: string;
  videoCodec: string;
  audioCodec: string;
  videoResolution: string;
  videoFrameRate: string;
  bitrate: number;
  audioChannels: number;
  duration: number;
  parts: Part[];
  available?: boolean;
  videoKnown?: boolean;
  hdr?: boolean;
  audioLanguages?: string[];
  subtitleLanguages?: string[];
}
export interface Item {
  management?: {
    name: string;
    web: string;
    reason: string;
    entries: string[];
    hold: boolean;
  };
  title: string;
  key: string;
  year: number;
  library: string;
  ignored: boolean;
  changed?: boolean;
  url: string;
  contentType: string;
  seriesTitle?: string;
  seasonEpisode?: string;
  media: Copy[];
  versionCount: number;
}
export interface Info {
  managers?: string[];
  name: string;
  url: string;
  libraries: string[];
  allowDelete: boolean;
}
export interface Result {
  title?: string;
  key: string;
  mediaId: number;
  error: string;
}
export type Mode = "dupes" | "samples";
export interface Job {
  kind: Mode | "delete";
  id: string;
  running: boolean;
  stopped: boolean;
  error: string;
  page: number;
  count: number;
  total: number;
  rows: Item[] | Result[];
}

export async function api<T>(path: string, data?: unknown): Promise<T> {
  // Obtain a fresh session-bound token before each write. Never replay a write.
  const csrf = data ? await api<{ token: string }>("server/csrf") : undefined;
  const response = await fetch("/" + path, {
    mode: "same-origin",
    redirect: "error",
    ...(csrf
      ? {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Cleanarr": "1",
            "X-CSRFToken": csrf.token,
          },
          body: JSON.stringify(data),
        }
      : {}),
    signal: AbortSignal.timeout(90000),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result)
    throw new Error(
      result?.error ||
        "Request failed (" + response.status + "). Refresh to reconnect.",
    );
  return result;
}

export function bytes(n: number) {
  const i = n > 0 ? Math.min(4, Math.floor(Math.log2(n) / 10)) : 0;
  return (
    (n / 1024 ** i).toLocaleString(undefined, { maximumFractionDigits: 2 }) +
    " " +
    ["B", "KiB", "MiB", "GiB", "TiB"][i]
  );
}
export const size = (copy: Copy) =>
  copy.parts.reduce((a, p) => a + (p.size || 0), 0);
export const label = (item: Item) =>
  item.seriesTitle
    ? [item.seriesTitle, item.seasonEpisode, item.title]
        .filter(Boolean)
        .join(" · ")
    : item.title + (item.year ? " (" + item.year + ")" : "");
export const identity = (item: Item, copy: Copy) => item.key + ":" + copy.id;
export const eligible = (item: Item, copy: Copy) =>
  (!item.management ||
    (!item.management.hold &&
      (copy.management?.state === "download" ||
        copy.management?.state === "untracked"))) &&
  !item.ignored &&
  !item.changed &&
  copy.available !== false &&
  item.versionCount > 1 &&
  copy.parts.length > 0 &&
  copy.parts.every((p) => p.file) &&
  copy.id > 0;
