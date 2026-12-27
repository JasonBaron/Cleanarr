export interface Part {
  id: number;
  file: string;
  size: number;
}
export interface Copy {
  id: number;
  width: number;
  height: number;
  videoCodec: string;
  audioCodec: string;
  videoResolution: string;
  videoFrameRate: string;
  bitrate: number;
  audioChannels: number;
  duration: number;
  parts: Part[];
}
export interface Item {
  title: string;
  key: string;
  year: number;
  library: string;
  ignored: boolean;
  url: string;
  contentType: string;
  seriesTitle?: string;
  seasonEpisode?: string;
  media: Copy[];
  versionCount: number;
}
export interface Info {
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
  const response = await fetch("/" + path, {
    ...(data
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Cleanarr": "1" },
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
  !item.ignored &&
  item.versionCount > 1 &&
  copy.parts.length > 0 &&
  copy.parts.every((p) => p.file) &&
  copy.id > 0;
export function suggested(items: Item[]) {
  const selection = new Set<string>();
  for (const item of items) {
    const ranked = [...item.media].sort(
      (a, b) => (b.width || 0) - (a.width || 0) || size(b) - size(a),
    );
    for (const copy of ranked.slice(1))
      if (eligible(item, copy)) selection.add(identity(item, copy));
  }
  return selection;
}
