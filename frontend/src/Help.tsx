import { useRef, useState } from "react";
import { bytes, identity, size } from "./api";
import type { Item } from "./api";
import { plan, rules, policies } from "./rules";
import type { Settings, Policy } from "./rules";

const keeperHelp: Record<Settings["rule"], string> = {
  width:
    "Prefers more horizontal pixels, then the bigger file. A good starting point for keeping 4K. Two videos can have the same width and different heights or picture quality.",
  pixels:
    "Counts width × height, then favors more data per second, then size. Useful for different frame shapes. Black bars and upscaling can inflate the count.",
  bitrate:
    "Keeps the most data per second, then favors width and size. Useful for similar encodes. A less efficient 1080p file can beat a 4K file.",
  largest:
    "Keeps the most bytes, then favors width. Can preserve high-quality disc copies, but extra audio tracks or longer cuts also add size. Often frees less space.",
  hdr: "At equal width, prefers high dynamic range, then size. HDR can show brighter highlights and more color on compatible TVs. Older displays may need conversion.",
  hevc: "At equal width, prefers HEVC (H.265), then size. HEVC can keep good detail in a smaller file. Older players may need Plex to transcode it.",
};
export const policyHelp: Record<Policy, string> = {
  strict:
    "One warning skips the whole title. Minimizes review risk, but can leave obvious duplicates untouched.",
  individual:
    "Skip copies with warnings, including ties. Other copies of that title can still be suggested. Group warnings still block the title.",
  balanced:
    "Also include single-file ties with matching sizes and Plex metadata. Finds more likely duplicates, but matching metadata cannot prove identical content.",
  all: "Include copies even with warnings. Offers the most removals, but can lose HDR, languages, audio tracks or alternate cuts.",
};
export function estimate(items: Item[], s: Settings, flagged: boolean) {
  let count = 0,
    amount = 0,
    titles = 0;
  for (const item of items) {
    const result = plan(item, s);
    if (flagged && !result.warnings.length) continue;
    titles++;
    for (const c of item.media)
      if (result.suggestions.includes(identity(item, c))) {
        count++;
        amount += size(c);
      }
  }
  return { count, amount, titles };
}
const topics = {
  rule: "Keep preference",
  policy: "Bulk suggestions",
  pageSize: "Rows per page",
  space: "Space estimates",
};
type Topic = keyof typeof topics;
export function Help({
  topic,
  items,
  draft,
  flagged,
  choose,
}: {
  topic: Topic;
  items?: Item[];
  draft: Settings;
  flagged: boolean;
  choose: (s: Settings) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [show, setShow] = useState(false);
  const title = topics[topic];
  const options = topic === "rule" ? rules : policies;
  const field = topic === "rule" ? "rule" : "policy";
  return (
    <>
      <button
        className="helpButton"
        aria-label={"Explain " + title.toLowerCase()}
        aria-haspopup="dialog"
        onClick={() => {
          setShow(true);
          dialog.current?.showModal();
        }}
      >
        ?
      </button>
      <dialog
        onClose={() => setShow(false)}
        className="guide"
        aria-label={title + " guide"}
        ref={dialog}
      >
        <div className="guideHead">
          <h2>{title}</h2>
          <button onClick={() => dialog.current?.close()}>
            Back to settings
          </button>
        </div>
        {topic === "pageSize" ? (
          <>
            <p>
              Choose 10 or 25 for shorter pages and fewer posters to load.
              Choose 50 or 100 to compare more titles with less paging.
            </p>
            <p>
              This sets titles per library page and copies per review page.
              Suggestions and size estimates cover all matching pages. Page size
              never changes which files are kept.
            </p>
          </>
        ) : topic === "space" ? (
          <>
            <p>
              <b>Suggested</b> adds up the sizes Plex reports for copies the
              current rules would select across all filtered pages. Keepers are
              excluded.
            </p>
            <p>
              <b>Selected</b> uses the boxes you actually checked. For example,
              keeping a 10 GiB copy and selecting two 3 GiB copies gives a 6 GiB
              estimate.
            </p>
            <p>
              <b>Lifetime removed</b> is the size logged for past removals. It
              does not measure free disk space.
            </p>
            <p>
              1 TiB equals 1,024 GiB. Removing a file may free less space if
              another hard link, snapshot or trash folder retains its data.
              Saving settings or selecting files frees no space.
            </p>
          </>
        ) : (
          <>
            <p>
              {topic === "rule"
                ? "Cleanarr keeps the first copy under the chosen ranking. Each next criterion breaks a tie. Other copies go through your bulk suggestion rules."
                : "Choose how to handle warnings. Changed titles, unavailable files and shared paths always block suggestions for the entire title."}
            </p>
            <small>
              {items
                ? "Estimates cover all filtered pages with your other settings unchanged. Each row is an alternative."
                : "Finish a duplicate scan to compare estimated savings."}
            </small>
            {show &&
              Object.entries(options).map(([key, name]) => {
                const next = { ...draft, [field]: key } as Settings;
                const preview = items && estimate(items, next, flagged);
                const current = draft[field] === key;
                return (
                  <button
                    className="optionCard"
                    aria-pressed={current}
                    key={key}
                    onClick={() => {
                      choose(next);
                      dialog.current?.close();
                    }}
                  >
                    <strong>
                      {name}
                      {current ? " ✓" : ""}
                    </strong>
                    <span>
                      {topic === "rule"
                        ? keeperHelp[next.rule]
                        : policyHelp[next.policy]}
                    </span>
                    {preview && (
                      <b>
                        {preview.count} suggested · {bytes(preview.amount)}{" "}
                        estimated
                      </b>
                    )}
                  </button>
                );
              })}
          </>
        )}
      </dialog>
    </>
  );
}
