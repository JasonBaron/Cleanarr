import Downloads from "./Downloads";
import { useEffect, useRef, useState } from "react";
import { api, bytes } from "./api";
import type { Item, Copy } from "./api";

type Entry = {
  id: number;
  title: string;
  year?: number;
  monitored: boolean;
  profile: string;
  folder: string;
  count: number;
  bytes: number;
};
type Release = {
  id: number;
  owner?: number;
  title: string;
  state: string;
  warning: boolean;
  reason: string;
  quality: string;
  path: string;
};
type ManagedFile = {
  id: number;
  path: string;
  size: number;
  quality: string;
  cutoff?: boolean;
  score?: number;
  tracks?: string[];
};
type Dashboard = {
  web: string;
  entries: Entry[];
  queue: { records: Release[]; total: number };
};
export type Target = { name: string; item?: Item };
export const managerLabel = (n: string) => n[0].toUpperCase() + n.slice(1);
const readable = (s: string) =>
  s.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
const cutoff = (value?: boolean) =>
  value === true
    ? "Below quality cutoff"
    : value === false
      ? "Quality cutoff met"
      : "";
export function managementText(copy: Copy) {
  const m = copy.management;
  if (!m) return "";
  return [
    m.state === "tracked"
      ? "Protected · " + m.owner
      : m.state === "download"
        ? "Download folder"
        : "No exact file match",
    m.profile,
    m.quality,
    cutoff(m.cutoff),
    m.monitored === false ? "Unmonitored" : "",
    ...m.queued.map(readable),
  ]
    .filter(Boolean)
    .join(" · ");
}
export function matchesManager(item: Item, filter: string) {
  if (!filter) return true;
  if (filter === "hold") return item.management?.hold;
  if (filter === "split") return (item.management?.entries.length ?? 0) > 1;
  if (filter === "queue")
    return item.media.some((c) => c.management?.queued.length);
  if (filter === "cutoff") return item.media.some((c) => c.management?.cutoff);
  if (filter === "downloads")
    return item.media.every((c) => c.management?.state === "download");
  return item.media.some((c) => c.management?.state === "tracked");
}

function useManager<T>(path: string) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    api<T>(path)
      .then((x) => {
        if (active) setData(x);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [path]);
  return { data, error };
}
function Files({ name, entry }: { name: string; entry: Entry }) {
  const { data, error } = useManager<{ files: ManagedFile[] }>(
    "managers/" + name + "/files/" + entry.id,
  );
  const [query, search] = useState("");
  const files = data?.files.filter((f) =>
    [f.path, ...(f.tracks || [])]
      .join(" ")
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  return (
    <>
      <h2>
        {entry.title} · {entry.profile}
      </h2>
      {files ? (
        <>
          <div className="row filters">
            <input
              type="search"
              placeholder="Search albums, tracks or paths"
              aria-label="Search files"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
            {files.length} files
          </div>
          <div className="managerList">
            {files.map((f) => (
              <section key={f.id}>
                <strong>
                  {f.tracks?.join(" / ") || f.path.split("/").pop()}
                </strong>
                <small>
                  {[
                    f.quality,
                    bytes(f.size),
                    cutoff(f.cutoff),
                    f.score != null ? "Custom format score " + f.score : "",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </small>
                <code>{f.path}</code>
              </section>
            ))}
          </div>
        </>
      ) : (
        <p role="status">{error || "Loading files…"}</p>
      )}
    </>
  );
}

function Library({ target }: { target: Target }) {
  const { name, item } = target;
  const { data, error } = useManager<Dashboard>("managers/" + name);
  const [tab, setTab] = useState(item ? "matches" : "queue");
  const [query, search] = useState("");
  const [page, setPage] = useState(0);
  const [entry, setEntry] = useState<Entry>();
  const [issues, onlyIssues] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  if (!data)
    return (
      <p role="status">{error || "Reading " + managerLabel(name) + "…"}</p>
    );
  if (entry)
    return (
      <>
        <p>
          <button onClick={() => setEntry(undefined)}>← Back to results</button>
        </p>
        <Files name={name} entry={entry} />
      </>
    );
  const { entries, queue, web } = data;
  const queued = tab === "queue";
  const catalog = new Map(entries.map((e) => [e.id, e]));
  const ids = new Set(item?.media.flatMap((m) => m.management?.owners || []));
  const results: (Entry | Release)[] = queued
    ? queue.records.filter((q) => !issues || q.warning)
    : tab === "matches"
      ? entries.filter((e) => ids.has(e.id))
      : entries;
  const visible = results.filter((r) =>
    ("state" in r
      ? [r.title, r.path, r.reason, r.state, catalog.get(r.owner ?? 0)?.title]
      : [r.title, r.folder, r.profile]
    )
      .join(" ")
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  const limit = 15;
  function reset() {
    setPage(0);
    panel.current?.scrollTo(0, 0);
  }
  function select(t: string) {
    setTab(t);
    search("");
    reset();
  }
  const kind =
    name === "lidarr" ? "Artists" : name === "sonarr" ? "Series" : "Movies";
  return (
    <>
      <div className="row managerTabs">
        {item && (
          <button
            aria-pressed={tab === "matches"}
            onClick={() => select("matches")}
          >
            Linked folders ({ids.size})
          </button>
        )}
        <button aria-pressed={queued} onClick={() => select("queue")}>
          Queue ({queue.total})
        </button>
        <button
          aria-pressed={tab === "library"}
          onClick={() => select("library")}
        >
          {kind} ({entries.length})
        </button>
        <button
          aria-pressed={tab === "downloads"}
          onClick={() => select("downloads")}
        >
          Downloads
        </button>
        <div className="grow" />
        {web && (
          <a
            target="_blank"
            rel="noreferrer"
            href={
              web +
              (queued
                ? "/activity/queue"
                : tab === "downloads"
                  ? "/wanted/missing"
                  : "")
            }
          >
            Open {managerLabel(name)} ↗
          </a>
        )}
      </div>
      {tab === "downloads" ? (
        <Downloads name={name} item={item} />
      ) : (
        <>
          {queued ? (
            <p className="sub">
              Review blocked or failed imports in {managerLabel(name)}. Check
              the destination and compare the existing file before manual
              import.{" "}
              {queue.records.length < queue.total &&
                "Showing the first " + queue.records.length + " queue records."}
            </p>
          ) : tab === "matches" && item ? (
            <p className="sub">
              {item.seriesTitle || item.title} ·{" "}
              {item.management?.reason ||
                "Compare the tracked file with the preferred copy before upgrading."}
            </p>
          ) : null}
          <div className="row filters">
            <input
              type="search"
              aria-label="Search manager"
              placeholder={
                queued
                  ? "Search releases or import errors"
                  : "Search names, folders or profiles"
              }
              value={query}
              onChange={(e) => {
                search(e.target.value);
                reset();
              }}
            />
            {queued && (
              <label>
                <input
                  type="checkbox"
                  checked={issues}
                  onChange={(e) => {
                    onlyIssues(e.target.checked);
                    reset();
                  }}
                />
                Issues only ({queue.records.filter((r) => r.warning).length})
              </label>
            )}
          </div>
          <div className="managerList" ref={panel}>
            {!visible.length && (
              <p>
                {tab === "matches" && !ids.size
                  ? "No manager folder matches these paths. Check the queue and search the library before importing."
                  : "No matching records."}
              </p>
            )}
            {tab === "matches" && item && (
              <button
                onClick={() => {
                  select("library");
                  search(item.seriesTitle || item.title);
                }}
              >
                Search by title
              </button>
            )}
            {visible.slice(page * limit, (page + 1) * limit).map((r) => {
              const owner = "state" in r ? catalog.get(r.owner ?? 0) : r;
              return (
                <section key={r.id}>
                  <div className="row">
                    <strong className="grow">
                      {r.title}
                      {"year" in r && !!r.year ? " (" + r.year + ")" : ""}
                    </strong>
                    {owner && (
                      <button onClick={() => setEntry(owner)}>
                        View files
                      </button>
                    )}
                  </div>
                  {"state" in r && (
                    <>
                      <small className={r.warning ? "copyNote" : ""}>
                        {[readable(r.state), r.quality, r.reason]
                          .filter(Boolean)
                          .join(" · ")}
                      </small>
                      <code>{r.path}</code>
                    </>
                  )}
                  {owner && (
                    <>
                      <small>
                        {[
                          owner.title,
                          owner.profile,
                          owner.monitored ? "Monitored" : "Unmonitored",
                          owner.count + " files",
                          bytes(owner.bytes),
                        ].join(" · ")}
                      </small>
                      <code>{owner.folder}</code>
                    </>
                  )}
                </section>
              );
            })}
          </div>
          {visible.length > limit && (
            <div className="row pager">
              <button
                disabled={!page}
                onClick={() => {
                  setPage(page - 1);
                  panel.current?.scrollTo(0, 0);
                }}
              >
                Previous
              </button>
              {page + 1} / {Math.ceil(visible.length / limit)}
              <button
                disabled={(page + 1) * limit >= visible.length}
                onClick={() => {
                  setPage(page + 1);
                  panel.current?.scrollTo(0, 0);
                }}
              >
                Next
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
}
export default function Managers({
  names,
  initial,
  close,
}: {
  names: string[];
  initial: Target;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [target, change] = useState(initial);
  const [version, reload] = useState(0);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      className="managers"
      aria-label="Media managers"
      ref={dialog}
      onClose={close}
    >
      <div className="row">
        <h2 className="grow">Managers · Read only</h2>
        <button onClick={() => reload((v) => v + 1)}>Refresh</button>
        <button onClick={() => dialog.current?.close()}>Close</button>
      </div>
      <div className="row managerTabs">
        {names.map((n) => (
          <button
            key={n}
            aria-pressed={n === target.name}
            onClick={() => change(initial.name === n ? initial : { name: n })}
          >
            {managerLabel(n)}
          </button>
        ))}
      </div>
      <Library key={target.name + version} target={target} />
      <small>
        Changes happen in the manager. Rescan Plex duplicates in Cleanarr to
        update protection.
      </small>
    </dialog>
  );
}
