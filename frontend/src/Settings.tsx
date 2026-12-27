import { useRef, useState } from "react";
import { rules, sizes, storageKey, defaults } from "./rules";
import type { Settings } from "./rules";
export default function Preferences({
  value,
  save,
}: {
  value: Settings;
  save: (s: Settings) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, set] = useState(value);
  const [temporary, warn] = useState(false);
  return (
    <>
      <button
        onClick={() => {
          set(value);
          dialog.current?.showModal();
        }}
      >
        Settings
      </button>
      {temporary && (
        <small role="status">Settings apply to this tab only.</small>
      )}
      <dialog className="prefs" aria-label="Review settings" ref={dialog}>
        <h2>Review settings</h2>
        <p>
          Saved in this browser. Changing a keep rule clears the current
          selection. Deletion is controlled on the server.
        </p>
        <label>
          Rows per page
          <select
            value={draft.pageSize}
            onChange={(e) =>
              set({ ...draft, pageSize: Number(e.target.value) })
            }
          >
            {sizes.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <label>
          Keep preference
          <select
            value={draft.rule}
            onChange={(e) =>
              set({ ...draft, rule: e.target.value as Settings["rule"] })
            }
          >
            {Object.entries(rules).map(([key, name]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={draft.shallow}
            onChange={(e) => set({ ...draft, shallow: e.target.checked })}
          />
          Prefer fewer folders on ties
        </label>
        <label>
          <input
            type="checkbox"
            checked={draft.keepHD}
            onChange={(e) => set({ ...draft, keepHD: e.target.checked })}
          />
          Keep an HD fallback alongside 4K
        </label>
        <label>
          <input
            type="checkbox"
            checked={draft.skip}
            onChange={(e) => set({ ...draft, skip: e.target.checked })}
          />
          Skip flagged titles in bulk suggestions
        </label>
        <small>
          Flags include ties, runtime differences over a minute, possible
          quality or language loss and incomplete data. Changed titles,
          unavailable files and shared paths always prevent bulk selection for
          that title.
        </small>
        <div className="row">
          <button onClick={() => set(defaults)}>Defaults</button>
          <div className="grow" />
          <button onClick={() => dialog.current?.close()}>Cancel</button>
          <button
            className="primary"
            onClick={() => {
              try {
                localStorage.setItem(storageKey, JSON.stringify(draft));
                warn(false);
              } catch {
                warn(true);
              }
              save(draft);
              dialog.current?.close();
            }}
          >
            Save settings
          </button>
        </div>
      </dialog>
    </>
  );
}
