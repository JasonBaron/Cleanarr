import { useEffect, useMemo, useRef, useState } from "react";
import { api, bytes, eligible, identity, label, size } from "./api";
import type { Info, Item, Job, Mode, Result } from "./api";

import Managers, {
  managerLabel,
  managementText,
  matchesManager,
  type Target,
} from "./Managers";
import Preferences from "./Settings";
import { description, loadSettings, plan, policies, rules } from "./rules";
const errorText = (error: unknown) =>
  error instanceof Error ? error.message : "Request failed";
const modes: Array<[Mode, string]> = [
  ["dupes", "Duplicates"],
  ["samples", "Samples"],
];

export default function App() {
  const [settings, setSettings] = useState(loadSettings);
  const { pageSize } = settings;
  const [manager, setManager] = useState<Target>();
  const [scope, setScope] = useState("");
  const [flagged, setFlagged] = useState(false);
  const [info, setInfo] = useState<Info>();
  const [total, setTotal] = useState(0);
  const [mode, setMode] = useState<Mode>("dupes");
  const [items, setItems] = useState<Item[]>([]);
  const [results, setResults] = useState<Result[]>([]);
  const [job, setJob] = useState<Job>();
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [library, setLibrary] = useState("");
  const [showIgnored, setShowIgnored] = useState(false);
  const [selected, setSelected] = useState(new Set<string>());
  const [page, setPage] = useState(0);
  const [reviewPage, setReviewPage] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const mounted = useRef(true);
  const locked = busy || !!job?.running;
  const scanning = locked && job?.kind !== "delete";
  const deleting = job?.kind === "delete";
  const failures = results.filter((r) => r.error);
  const plans = useMemo(
    () => new Map(items.map((i) => [i.key, plan(i, settings)])),
    [items, settings],
  );
  const filtered = items.filter(
    (item) =>
      matchesManager(item, scope) &&
      (showIgnored || !item.ignored) &&
      (!library || item.library === library) &&
      (!query ||
        [label(item), ...item.media.flatMap((m) => m.parts.map((p) => p.file))]
          .join(" ")
          .toLowerCase()
          .includes(query.toLowerCase())),
  );
  const visible =
    mode === "dupes" && flagged
      ? filtered.filter((item) => plans.get(item.key)?.warnings.length)
      : filtered;
  const suggested = visible.flatMap((i) => plans.get(i.key)?.suggestions ?? []);
  const chosen = visible.flatMap((item) =>
    item.media
      .filter((m) => selected.has(identity(item, m)))
      .map((copy) => ({ item, copy })),
  );
  const amount = chosen.reduce((a, { copy }) => a + size(copy), 0);
  const pages = Math.max(1, Math.ceil(visible.length / pageSize));
  const current = Math.min(page, pages - 1);
  const ready =
    !locked && !deleting && !job?.error && !job?.stopped && !!job && !problem;

  function reset() {
    setSelected(new Set());
    setPage(0);
  }
  async function totals() {
    const data = await api<Record<string, number>>("server/deleted-sizes");
    setTotal(Object.values(data).reduce((a, b) => a + b, 0));
  }
  async function follow(first: Job) {
    let next = first;
    while (mounted.current) {
      const batch = next;
      setJob(batch);
      if (batch.kind === "delete") {
        setResults((prev) => prev.concat(batch.rows as Result[]));
      } else {
        setMode(batch.kind);
        setItems((prev) => prev.concat(batch.rows as Item[]));
      }
      if (!batch.running) {
        if (batch.kind === "delete") await totals();
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
      const response = await api<{ job: Job | null }>(
        "jobs?id=" + batch.id + "&offset=" + batch.count,
      );
      if (!response.job || response.job.id !== batch.id)
        throw new Error("The active job changed. Reload to reconnect.");
      next = response.job;
    }
  }
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setProblem("");
    try {
      await action();
    } catch (e) {
      setProblem(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  async function start(kind: Mode) {
    reset();
    setMode(kind);
    setItems([]);
    setResults([]);
    setJob(undefined);
    setFlagged(false);
    setQuery("");
    setLibrary("");
    await follow(await api<Job>("jobs", { kind }));
  }
  useEffect(() => {
    mounted.current = true;
    void run(async () => {
      setInfo(await api<Info>("server/info"));
      await totals();
      const { job } = await api<{ job: Job | null }>("jobs");
      if (job?.running || job?.kind === "delete") await follow(job);
      else await start("dupes");
    });
    return () => {
      mounted.current = false;
    };
  }, []);

  async function remove() {
    dialog.current?.close();
    const entries = chosen.map(({ item, copy }) => [item.key, copy.id]);
    await run(async () => {
      const batch = await api<Job>("jobs", {
        kind: "delete",
        scanId: job?.id,
        entries,
      });
      reset();
      setResults([]);
      setItems([]);
      await follow(batch);
    });
  }
  function ignore(item: Item) {
    void run(async () => {
      await api("content/" + (item.ignored ? "unignore" : "ignore"), {
        content_key: item.key,
      });
      setItems((old) =>
        old.map((x) =>
          x.key === item.key ? { ...x, ignored: !x.ignored } : x,
        ),
      );
      setSelected(
        (old) => new Set([...old].filter((k) => !k.startsWith(item.key + ":"))),
      );
    });
  }

  return (
    <>
      <header>
        <div className="wrap head">
          <div className="brand">
            <svg viewBox="0 0 32 32" width="34" aria-hidden="true">
              <rect width="32" height="32" rx="8" fill="#61dfbf" />
              <path
                d="M8 11H23M8 16H18M8 21H14M19 21l2 2 5-6"
                stroke="#123333"
                strokeWidth="2.5"
                fill="none"
                strokeLinecap="round"
              />
            </svg>
            Cleanarr
          </div>
          <span className="badge">
            {info?.allowDelete ? "Deletion enabled" : "Review only"}
          </span>
          {info && (
            <a href={info.url} target="_blank" rel="noreferrer">
              {info.name} ↗
            </a>
          )}
        </div>
      </header>
      <main className="wrap">
        <div className="row top">
          <div>
            <h1>Library review</h1>
            <span className="sub">{info?.libraries.join(" · ")}</span>
          </div>
          <div className="right">
            <small>Lifetime removed</small>
            <strong>{bytes(total)}</strong>
          </div>
        </div>
        <div className="row tabs">
          {modes.map(([value, text]) => (
            <button
              key={value}
              className={mode === value ? "active" : ""}
              disabled={locked}
              onClick={() => void run(() => start(value))}
            >
              {text}
            </button>
          ))}
          <div className="grow" />
          {!!info?.managers?.length && (
            <button onClick={() => setManager({ name: info.managers![0] })}>
              Managers
            </button>
          )}
          {manager && info?.managers && (
            <Managers
              names={info.managers}
              initial={manager}
              close={() => setManager(undefined)}
            />
          )}
          <Preferences
            items={mode === "dupes" && ready ? filtered : undefined}
            flagged={flagged}
            value={settings}
            save={(next) => {
              if (
                settings.rule !== next.rule ||
                settings.shallow !== next.shallow ||
                settings.keepHD !== next.keepHD ||
                settings.policy !== next.policy
              )
                reset();
              else setPage(Math.floor((current * pageSize) / next.pageSize));
              setSettings(next);
            }}
          />
          {job?.running ? (
            <button
              disabled={job.stopped}
              onClick={() =>
                void api("jobs/stop", { id: job.id }).catch((e) =>
                  setProblem(errorText(e)),
                )
              }
            >
              {job.stopped
                ? "Stopping…"
                : "Stop after current " + (deleting ? "copy" : "page")}
            </button>
          ) : (
            <button
              disabled={busy || !info}
              onClick={() => void run(() => start(mode))}
            >
              Rescan
            </button>
          )}
        </div>
        {problem && (
          <div className="warn" role="alert">
            {problem}{" "}
            <button onClick={() => location.reload()}>Reconnect</button>
          </div>
        )}
        {job?.error && (
          <div className="warn" role="alert">
            {job.error}
          </div>
        )}
        {job?.stopped && !job.running && (
          <div className="warn">Stopped. Rescan for current results.</div>
        )}
        {deleting ? (
          <section className="panel">
            <h2>
              {job.running
                ? "Removing copies…"
                : job.stopped || job.error
                  ? "Removal interrupted"
                  : "Removal finished"}
            </h2>
            <progress max={job.total} value={job.count} />
            <p role="status">
              {job.count - failures.length} confirmed · {failures.length} failed
              or unconfirmed · {job.total - job.count} remaining
            </p>
            {failures.length > 0 && (
              <p>
                Rescan before retrying. A lost response can follow a successful
                deletion.
              </p>
            )}
            {failures.map((r) => (
              <p className="warn" key={r.key + ":" + r.mediaId}>
                {r.title || r.key} · Copy {r.mediaId} · {r.error}
              </p>
            ))}
            {!locked && (
              <button
                className="primary"
                onClick={() => void run(() => start(mode))}
              >
                Rescan library
              </button>
            )}
          </section>
        ) : (
          <>
            <div className="row filters">
              <input
                type="search"
                aria-label="Search"
                value={query}
                placeholder="Search titles or file paths"
                onChange={(e) => {
                  setQuery(e.target.value);
                  reset();
                }}
              />
              <select
                aria-label="Library"
                value={library}
                onChange={(e) => {
                  setLibrary(e.target.value);
                  reset();
                }}
              >
                <option value="">All libraries</option>
                {info?.libraries.map((l) => (
                  <option key={l}>{l}</option>
                ))}
              </select>
              {!!info?.managers?.length && (
                <select
                  aria-label="Manager filter"
                  value={scope}
                  onChange={(e) => {
                    setScope(e.target.value);
                    reset();
                  }}
                >
                  <option value="">All manager states</option>
                  <option value="hold">On hold</option>
                  <option value="split">Multiple entries</option>
                  <option value="tracked">Tracked copy</option>
                  <option value="downloads">Downloads only</option>
                  <option value="queue">In queue</option>
                  <option value="cutoff">Below cutoff</option>
                </select>
              )}
              <label>
                <input
                  type="checkbox"
                  checked={showIgnored}
                  onChange={(e) => {
                    setShowIgnored(e.target.checked);
                    reset();
                  }}
                />{" "}
                Show ignored
              </label>
              {mode === "dupes" && (
                <label>
                  <input
                    type="checkbox"
                    checked={flagged}
                    onChange={(e) => {
                      setFlagged(e.target.checked);
                      reset();
                    }}
                  />
                  Flagged only
                </label>
              )}
            </div>
            <div className="row actions">
              <div className="grow" role="status">
                <strong>{visible.length} titles</strong> · {chosen.length}{" "}
                selected · {bytes(amount)} estimated
                <small>
                  {scanning
                    ? "Scanning Plex · " + (job?.page || 0) + " pages complete"
                    : mode === "dupes"
                      ? [
                          rules[settings.rule],
                          settings.shallow
                            ? "Fewer folders on ties"
                            : "Plex order on ties",
                          settings.keepHD ? "Keep HD fallback" : null,
                          policies[settings.policy],
                          suggested.length + " suggested across all pages",
                        ]
                          .filter(Boolean)
                          .join(" · ")
                      : "Under 5 minutes. Short videos may be intentional."}
                </small>
              </div>
              {mode === "dupes" && (
                <button
                  disabled={!ready || !suggested.length}
                  onClick={() => setSelected(new Set(suggested))}
                >
                  Select all suggested
                </button>
              )}
              <button
                disabled={!selected.size || locked}
                onClick={() => setSelected(new Set())}
              >
                Clear
              </button>
              <button
                className="primary"
                disabled={!chosen.length || !ready}
                onClick={() => {
                  setReviewPage(0);
                  dialog.current?.showModal();
                }}
              >
                Review ({chosen.length})
              </button>
            </div>
            {!visible.length && (
              <section className="panel">
                {scanning
                  ? "Reading Plex libraries…"
                  : problem || job?.error
                    ? "Scan unavailable."
                    : job?.stopped
                      ? "Scan stopped."
                      : "No matches in this view."}
              </section>
            )}
            {visible
              .slice(current * pageSize, (current + 1) * pageSize)
              .map((item) => (
                <article key={item.key}>
                  <div className="row item">
                    <span className="poster">
                      <svg
                        width="22"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.6"
                        aria-hidden="true"
                      >
                        <rect x="3" y="3" width="18" height="18" rx="3" />
                        <path d="M3 8h18M8 3 6 8m8-5-2 5m8-5-2 5M10 12v5l5-2.5z" />
                      </svg>
                      <img
                        width="36"
                        height="48"
                        loading="lazy"
                        alt=""
                        onError={(e) => (e.currentTarget.hidden = true)}
                        src={
                          "/server/thumbnail?content_key=" +
                          encodeURIComponent(item.key)
                        }
                      />
                    </span>
                    <div className="grow">
                      <h2>{label(item)}</h2>
                      <small>
                        {item.library} · {item.versionCount}{" "}
                        {item.versionCount === 1
                          ? "copy · protected"
                          : "copies"}
                        {item.ignored ? " · ignored" : ""}
                      </small>
                    </div>
                    {item.management && (
                      <button
                        onClick={() =>
                          setManager({ name: item.management!.name, item })
                        }
                      >
                        {managerLabel(item.management.name)}
                        {item.management.hold ? " · On hold" : ""}
                      </button>
                    )}
                    <a target="_blank" rel="noreferrer" href={item.url}>
                      Plex ↗
                    </a>
                    <button disabled={!ready} onClick={() => ignore(item)}>
                      {item.ignored ? "Unignore" : "Ignore"}
                    </button>
                  </div>
                  {mode === "samples" && item.management?.hold && (
                    <div className="flags">{item.management.reason}</div>
                  )}
                  {mode === "dupes" &&
                    !!plans.get(item.key)?.groupWarnings.length && (
                      <div className="flags">
                        <strong>Check before removal</strong> ·{" "}
                        {plans.get(item.key)?.groupWarnings.join(" · ")}
                      </div>
                    )}
                  {item.media.map((copy) => {
                    const id = identity(item, copy);
                    const checked = selected.has(id);
                    const decision = plans.get(item.key);
                    const flags = decision?.reasons.get(copy.id);
                    const proposed = decision?.suggestions.includes(id);
                    const last =
                      item.media.filter((m) => selected.has(identity(item, m)))
                        .length >=
                      item.versionCount - 1;
                    return (
                      <label
                        key={id}
                        className={"copy" + (checked ? " chosen" : "")}
                      >
                        <input
                          type="checkbox"
                          aria-label={
                            "Select " + label(item) + " copy " + copy.id
                          }
                          checked={checked}
                          disabled={
                            !ready ||
                            !eligible(item, copy) ||
                            (!checked && last)
                          }
                          onChange={() => {
                            const s = new Set(selected);
                            if (checked) s.delete(id);
                            else s.add(id);
                            setSelected(s);
                          }}
                        />
                        <div className="file">
                          <strong>{bytes(size(copy))}</strong>{" "}
                          <span>{description(copy)}</span>
                          {copy.management && (
                            <small className="managed">
                              {managementText(copy)}
                            </small>
                          )}
                          {mode === "dupes" && !!flags?.length && (
                            <small className="copyNote">
                              {proposed ? "Suggested" : "Check before removal"}{" "}
                              · {flags.join(" · ")}
                            </small>
                          )}
                          {copy.parts.map((p) => (
                            <code key={p.id}>
                              {p.file || "Path unavailable"}
                            </code>
                          ))}
                        </div>
                        {checked ? (
                          <b>Selected</b>
                        ) : last ? (
                          <b>Keep</b>
                        ) : mode === "dupes" && proposed ? (
                          <b>Suggested</b>
                        ) : mode === "dupes" &&
                          decision?.keep.includes(copy) &&
                          copy.available &&
                          !item.changed ? (
                          <b>Preferred</b>
                        ) : null}
                      </label>
                    );
                  })}
                </article>
              ))}
            {pages > 1 && (
              <div className="row pager">
                <button
                  disabled={!current}
                  onClick={() => {
                    setPage(current - 1);
                    window.scrollTo(0, 0);
                  }}
                >
                  Previous
                </button>
                {current + 1} / {pages}
                <button
                  disabled={current + 1 >= pages}
                  onClick={() => {
                    setPage(current + 1);
                    window.scrollTo(0, 0);
                  }}
                >
                  Next
                </button>
              </div>
            )}
          </>
        )}
      </main>
      <dialog ref={dialog} aria-label="Review selection">
        <h2>
          Review {chosen.length} copies · {bytes(amount)} estimated
        </h2>
        <p>
          {info?.allowDelete
            ? "Plex will permanently delete files marked for removal. Closing the tab will not stop the queue."
            : "Review only. Media deletion is disabled on this server."}
        </p>
        <small>
          Sum of selected file sizes across all pages. Actual disk space freed
          may be lower.
        </small>
        {chosen.length > pageSize && (
          <div className="row pager">
            <button
              disabled={!reviewPage}
              onClick={() => setReviewPage(reviewPage - 1)}
            >
              Previous
            </button>
            {reviewPage + 1} / {Math.ceil(chosen.length / pageSize)}
            <button
              disabled={(reviewPage + 1) * pageSize >= chosen.length}
              onClick={() => setReviewPage(reviewPage + 1)}
            >
              Next
            </button>
          </div>
        )}
        <div className="review" key={reviewPage}>
          {chosen
            .slice(reviewPage * pageSize, (reviewPage + 1) * pageSize)
            .map(({ item, copy }) => (
              <div key={identity(item, copy)}>
                <strong>{label(item)}</strong>
                {mode === "dupes" && (
                  <>
                    {!!plans.get(item.key)?.groupWarnings.length && (
                      <small className="flags">
                        {plans.get(item.key)?.groupWarnings.join(" · ")}
                      </small>
                    )}
                    {item.media
                      .filter((m) => !selected.has(identity(item, m)))
                      .map((m) => (
                        <section key={m.id}>
                          <small>
                            <b>Keep</b> · {bytes(size(m))} · {description(m)}
                            {m.management && <small>{managementText(m)}</small>}
                          </small>
                          {m.parts.map((p) => (
                            <code key={p.id}>{p.file}</code>
                          ))}
                        </section>
                      ))}
                  </>
                )}
                <section className="chosen">
                  <small>
                    <b>Selected for removal</b> · {bytes(size(copy))} ·{" "}
                    {description(copy)}
                  </small>
                  {mode === "dupes" && (
                    <small className="copyNote">
                      {plans.get(item.key)?.keep.includes(copy)
                        ? "Manual selection of a preferred copy. Check the remaining versions."
                        : plans
                            .get(item.key)
                            ?.reasons.get(copy.id)
                            ?.join(" · ")}
                    </small>
                  )}
                  {copy.parts.map((p) => (
                    <code key={p.id}>{p.file}</code>
                  ))}
                </section>
              </div>
            ))}
        </div>
        <div className="row">
          <button onClick={() => dialog.current?.close()}>Back</button>
          <div className="grow" />
          {info?.allowDelete && (
            <button
              className="danger"
              disabled={!ready}
              onClick={() => void remove()}
            >
              Permanently delete {chosen.length} copies
            </button>
          )}
        </div>
      </dialog>
    </>
  );
}
