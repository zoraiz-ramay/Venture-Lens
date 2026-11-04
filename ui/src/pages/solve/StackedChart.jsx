import React from "react";
import { LEVEL_ORDER, LEVEL_TONE as TONE, LEVELS } from "./labels.js";
import { barFilter, segmentFilter } from "./answerData.js";
import ChartCard from "./ChartCard.jsx";

/* How each startup is linked to Siemens: one row per kind of link, split by how well the link is
   evidenced. Evidence level is ordinal, so the segments are one hue in lightness steps
   (--viz-level-1 = Sourced, the most trustworthy, to --viz-level-5 = Self-reported), always in that
   order and with a legend; a 2px gap of card colour separates touching segments. The row's label
   filters to every startup with that link; a segment filters to those whose link is evidenced at
   that level. Values are not written inside segments — a narrow one cannot hold its number — the
   legend, the tooltip and the summary carry them. */

const unit = (n) => (n === 1 ? "startup" : "startups");

export default function StackedChart({ view, active, onFilter }) {
  const order = (view.series || []).map((s) => s.key).sort((a, b) => LEVEL_ORDER.indexOf(a) - LEVEL_ORDER.indexOf(b));
  const labelOf = Object.fromEntries((view.series || []).map((s) => [s.key, s.label || LEVELS[s.key] || s.key]));
  const rows = view.data.map((d) => ({ ...d, total: order.reduce((a, k) => a + (d.values?.[k] || 0), 0) }))
    .sort((a, b) => b.total - a.total);
  const used = order.filter((k) => rows.some((r) => r.values?.[k] > 0));
  const max = Math.max(...rows.map((r) => r.total), 1);
  const summary = rows.map((r) => `${r.label}: ${used.filter((k) => r.values?.[k]).map((k) => `${r.values[k]} ${labelOf[k]}`).join(", ")}`).join("; ");
  return (
    <ChartCard id={`viz-${view.id}`} title={view.title} summary={summary}>
      <ul className="viz-legend" aria-label="Evidence level, most to least trustworthy">
        {used.map((k) => <li key={k}><span className="viz-key" style={{ background: TONE[k] }} />{labelOf[k]}</li>)}
      </ul>
      <ul className={`viz-stack-rows${rows.some((r) => active?.startsWith(`${view.id}|${r.label}`)) ? " has-active" : ""}`}>
        {rows.map((r) => {
          const rowFilter = { ...barFilter({ ...view, id: "by_relationship" }, r), key: `${view.id}|${r.label}`, text: r.label };
          const rowOn = active === rowFilter.key;
          return (
            <li key={r.label} className="viz-stack-row">
              <button type="button" className={`viz-stack-label${rowOn ? " on" : ""}`} aria-pressed={rowOn}
                aria-label={`${r.label}, ${r.total} ${unit(r.total)}`} title={`${r.label}: ${r.total} ${unit(r.total)}`}
                onClick={() => onFilter(rowOn ? null : rowFilter)}>{r.label}</button>
              <span className="viz-stack-track">
                <span className="viz-stack-bar" style={{ width: `${(100 * r.total) / max}%` }}>
                  {used.filter((k) => r.values?.[k] > 0).map((k) => {
                    const f = segmentFilter(view, r, k);
                    const on = active === f.key;
                    const n = r.values[k];
                    return (
                      <button key={k} type="button" className={`viz-seg${on ? " on" : ""}`} aria-pressed={on}
                        style={{ flexGrow: n, background: TONE[k] }}
                        aria-label={`${r.label}, ${labelOf[k]}: ${n} ${unit(n)}`} title={`${labelOf[k]}: ${n} ${unit(n)}`}
                        onClick={() => onFilter(on ? null : f)} />
                    );
                  })}
                </span>
                <span className="viz-bar-value" aria-hidden="true">{r.total}</span>
              </span>
            </li>
          );
        })}
      </ul>
    </ChartCard>
  );
}
