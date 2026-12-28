import { useRef, useState } from "react";
import { policies, rules, sizes, storageKey, defaults } from "./rules";
import { Help, estimate, policyHelp } from "./Help";
import { bytes } from "./api";
import type { Item } from "./api";
import type { Settings, Policy } from "./rules";
export default function Preferences({
  items,
  flagged,
  value,
  save,
}: {
  items?: Item[];
  flagged: boolean;
  value: Settings;
  save: (s: Settings) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, set] = useState(value);
  const [temporary, warn] = useState(false);
  const [open, setOpen] = useState(false);
  const summary = open && items ? estimate(items, draft, flagged) : undefined;
  const helpProps = { draft, items, flagged, choose: set };
  return (
    <>
      <button
        onClick={() => {
          set(value);
          setOpen(true);
          dialog.current?.showModal();
        }}
      >
        Settings
      </button>
      {temporary && (
        <small role="status">Settings apply to this tab only.</small>
      )}
      <dialog
        onClose={(event) => {
          if (event.target === event.currentTarget) setOpen(false);
        }}
        className="prefs"
        aria-label="Review settings"
        ref={dialog}
      >
        <h2>Review settings</h2>
        <p>
          Saved in this browser. Changing rules clears your selection. Use ? to
          compare choices.
        </p>
        <label htmlFor="pref-pageSize">Rows per page</label>
        <div className="prefField">
          <select
            id="pref-pageSize"
            value={draft.pageSize}
            onChange={(e) =>
              set({ ...draft, pageSize: Number(e.target.value) })
            }
          >
            {sizes.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
          <Help topic="pageSize" {...helpProps} />
        </div>
        <label htmlFor="pref-rule">Keep preference</label>
        <div className="prefField">
          <select
            id="pref-rule"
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
          <Help topic="rule" {...helpProps} />
        </div>
        <label>
          <input
            type="checkbox"
            checked={draft.shallow}
            onChange={(e) => set({ ...draft, shallow: e.target.checked })}
          />
          <span>
            Prefer fewer folders on ties
            <small>Keep the less deeply nested file when rankings match.</small>
          </span>
        </label>
        <label>
          <input
            type="checkbox"
            checked={draft.keepHD}
            onChange={(e) => set({ ...draft, keepHD: e.target.checked })}
          />
          <span>
            Keep an HD fallback alongside 4K
            <small>
              Keep a 1080p copy for older players. This uses more space.
            </small>
          </span>
        </label>
        <label htmlFor="pref-policy">Bulk suggestions</label>
        <div className="prefField">
          <select
            id="pref-policy"
            value={draft.policy}
            onChange={(e) =>
              set({ ...draft, policy: e.target.value as Policy })
            }
          >
            {Object.entries(policies).map(([key, name]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </select>
          <Help topic="policy" {...helpProps} />
        </div>
        <small>{policyHelp[draft.policy]}</small>
        <div className="preview prefField">
          <div role="status">
            {summary ? (
              <>
                <strong>
                  {summary.count} suggested · {bytes(summary.amount)} estimated
                </strong>
                <small>
                  Size of proposed removals across {summary.titles} titles on
                  all matching pages. Actual space freed can be lower.
                </small>
              </>
            ) : (
              <small>
                Complete a duplicate scan to preview estimated savings.
              </small>
            )}
          </div>
          <Help topic="space" {...helpProps} />
        </div>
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
