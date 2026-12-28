import { useState } from "react";
import { api } from "./api";
import type { Item } from "./api";
import { useEffect } from "react";
type Folder = { id: string; path: string; folder: string; states: string[] };
type FileInfo = { path: string; quality: string };
type Preview = FileInfo & {
  destination: string;
  reason: string;
  action: string;
  existing: FileInfo[];
};
function ImportReview({ route }: { route: string }) {
  const [files, setFiles] = useState<Preview[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    api<{ files: Preview[] }>(route)
      .then((d) => {
        if (active) setFiles(d.files);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [route]);
  if (!files) return <p role="status">{error || "Checking manual import…"}</p>;
  return (
    <>
      {files.length === 0 && (
        <p>No files returned. Check the folder in the manager.</p>
      )}
      {files.map((f, i) => (
        <section key={i}>
          <strong>{f.action}</strong> · {f.quality}
          <code>{f.path}</code>
          {f.destination && <small>Library folder · {f.destination}</small>}
          {f.existing.map((e) => (
            <small key={e.path}>
              Tracked · {e.quality} · {e.path}
            </small>
          ))}
          {f.reason && <small className="copyNote">{f.reason}</small>}
        </section>
      ))}
    </>
  );
}
export default function Downloads({
  name,
  item,
}: {
  name: string;
  item?: Item;
}) {
  const [folders, setFolders] = useState<Folder[]>();
  const [error, setError] = useState("");
  const [query, search] = useState("");
  const [related, restrict] = useState(!!item);
  const [preview, show] = useState<Folder>();
  const route = "managers/" + name + "/downloads";
  useEffect(() => {
    let active = true;
    api<{ folders: Folder[] }>(route)
      .then((d) => {
        if (active) setFolders(d.folders);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [route]);
  if (!folders)
    return <p role="status">{error || "Loading download folders…"}</p>;
  const visible = folders.filter(
    (f) =>
      f.path.toLowerCase().includes(query.toLowerCase()) &&
      (!related ||
        item?.media.some((m) =>
          m.parts.some((p) => p.file?.startsWith(f.path + "/")),
        )),
  );
  return (
    <>
      <p className="sub">
        Use Manual Import in the manager for missing files. Confirm the library
        copy and check the download client before removing a source. Queue
        matches use paths and may be incomplete.
      </p>
      {preview ? (
        <>
          <button onClick={() => show(undefined)}>← All folders</button>
          <code>{preview.folder}</code>
          <div className="managerList">
            <ImportReview route={route + "/" + preview.id} />
          </div>
        </>
      ) : (
        <>
          <div className="row filters">
            <input
              type="search"
              aria-label="Search download folders"
              value={query}
              placeholder="Search download folders"
              onChange={(e) => search(e.target.value)}
            />
            {item && (
              <label>
                <input
                  type="checkbox"
                  checked={related}
                  onChange={(e) => restrict(e.target.checked)}
                />
                This title only
              </label>
            )}
            {visible.length} folders
          </div>
          <div className="managerList">
            {visible.map((f) => (
              <section className="row" key={f.id}>
                <div className="grow">
                  <code>{f.folder}</code>
                  {!!f.states.length && (
                    <small className="copyNote">{f.states.join(", ")}</small>
                  )}
                </div>
                <button onClick={() => show(f)}>Preview import</button>
              </section>
            ))}
          </div>
        </>
      )}
    </>
  );
}
