import React from "react";
import { barFilter, scopeNote } from "./answerData.js";
import StackedChart from "./StackedChart.jsx";
import ChartCard from "./ChartCard.jsx";

/* The answer's charts, one card each, drawn from the views the backend chose (closed set: bar,
   column, stacked_bar, compare). Hand-rolled HTML/CSS on purpose, like components/charts.jsx: no
   chart library for four shapes. The rules they keep (the dataviz method):
   - one series per bar chart, so one hue (--viz-bar) and no legend — the title names it;
   - bars at most 16px thick, rounded at the data end, square at the baseline, values at the tip
     in text colour, never in the bar's colour;
   - every bar is a button that filters the table below, with its label and count as its name and
     tooltip, and the whole row as the hit target, not just the painted bar;
   - every card carries a text summary for screen readers, so the picture is never the only way
     to read the numbers. */

const MAX_BARS = 7;
const unit = (n) => (n === 1 ? "startup" : "startups");

// A long tail folds into "Other" rather than shrinking every bar to a sliver; it still filters,
// to any of the startups it stands for.
function barsOf(view) {
  const items = [...view.data].sort((a, b) => (view.type === "bar" ? b.value - a.value : 0));
  const bars = items.map((item) => ({ label: item.label, value: item.value, filter: barFilter(view, item) }));
  if (view.type !== "bar" || bars.length <= MAX_BARS + 1) return bars;
  const rest = bars.slice(MAX_BARS);
  return [...bars.slice(0, MAX_BARS), { label: `Other (${rest.length})`, value: rest.reduce((a, b) => a + b.value, 0),
    filter: { key: `${view.id}|other`, text: `${view.title}: other`, match: (r) => rest.some((b) => b.filter.match(r)) } }];
}

function BarChart({ view, active, onFilter }) {
  const bars = barsOf(view);
  const max = Math.max(...bars.map((b) => b.value), 1);
  const anyOn = bars.some((b) => b.filter.key === active);
  return (
    <ChartCard id={`viz-${view.id}`} title={view.title} summary={bars.map((b) => `${b.label}: ${b.value}`).join(", ")}>
      <ul className={`viz-bars${anyOn ? " has-active" : ""}`}>
        {bars.map((b) => {
          const on = b.filter.key === active;
          return (
            <li key={b.label}>
              <button type="button" className={`viz-bar-row${on ? " on" : ""}`} aria-pressed={on}
                aria-label={`${b.label}, ${b.value} ${unit(b.value)}`} title={`${b.label}: ${b.value} ${unit(b.value)}`}
                onClick={() => onFilter(on ? null : b.filter)}>
                <span className="viz-bar-label">{b.label}</span>
                <span className="viz-bar-track" aria-hidden="true">
                  <span className="viz-bar-fill" style={{ width: `${Math.max((100 * b.value) / max, 1.5)}%` }} />
                  <span className="viz-bar-value">{b.value}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </ChartCard>
  );
}

function ColumnChart({ view, active, onFilter }) {
  const cols = barsOf(view);
  const max = Math.max(...cols.map((b) => b.value), 1);
  const anyOn = cols.some((b) => b.filter.key === active);
  return (
    <ChartCard id={`viz-${view.id}`} title={view.title} summary={cols.map((b) => `${b.label}: ${b.value}`).join(", ")}>
      <ul className={`viz-columns${anyOn ? " has-active" : ""}`}>
        {cols.map((b) => {
          const on = b.filter.key === active;
          return (
            <li key={b.label}>
              <button type="button" className={`viz-col${on ? " on" : ""}`} aria-pressed={on}
                aria-label={`${b.label}, ${b.value} ${unit(b.value)}`} title={`${b.label}: ${b.value} ${unit(b.value)}`}
                onClick={() => onFilter(on ? null : b.filter)}>
                <span className="viz-col-plot" aria-hidden="true">
                  <span className="viz-col-value">{b.value}</span>
                  <span className="viz-col-fill" style={{ height: `${Math.max((100 * b.value) / max, 2)}%` }} />
                </span>
                <span className="viz-col-label" aria-hidden="true">{b.label}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </ChartCard>
  );
}

/* Two numbers on one scale. When the smaller would be a sliver next to the larger, the ratio in
   words carries it ("8 of 312, about 2.6%") — the bar alone would read as zero. */
function CompareChart({ view, market }) {
  const [a, b] = view.data;
  const max = Math.max(a?.value || 0, b?.value || 0, 1);
  const ratio = a && b && b.value > 0 ? (100 * a.value) / b.value : null;
  const note = view.scope === "unfiltered"
    ? `Tracxn's figure is ${scopeNote(market) || "without your filters"}, so read the share as context, not as a rate.`
    : "";
  return (
    <ChartCard id={`viz-${view.id}`} title={view.title} note={note}
      summary={`${view.data.map((d) => `${d.label}: ${d.value}`).join(", ")}${ratio != null ? `; about ${ratio.toFixed(1)}%` : ""}`}>
      {ratio != null && (
        <p className="viz-ratio"><strong>{a.value.toLocaleString("en-GB")} of {b.value.toLocaleString("en-GB")}</strong>
          <span className="muted">about {ratio < 10 ? ratio.toFixed(1) : Math.round(ratio)}%</span></p>
      )}
      <ul className="viz-bars static" aria-hidden="true">
        {view.data.map((d) => (
          <li key={d.label} className="viz-bar-row">
            <span className="viz-bar-label">{d.label}</span>
            <span className="viz-bar-track">
              <span className="viz-bar-fill" style={{ width: `${Math.max((100 * d.value) / max, 0.8)}%` }} />
              <span className="viz-bar-value">{d.value.toLocaleString("en-GB")}{d.of != null ? ` of ${d.of}` : ""}</span>
            </span>
          </li>
        ))}
      </ul>
    </ChartCard>
  );
}

export default function ViewCharts({ charts, market, active, onFilter }) {
  if (!charts.length) return null;
  return (
    <div className="viz-grid">
      {charts.map((v) => {
        if (v.type === "bar") return <BarChart key={v.id} view={v} active={active} onFilter={onFilter} />;
        if (v.type === "column") return <ColumnChart key={v.id} view={v} active={active} onFilter={onFilter} />;
        if (v.type === "stacked_bar") return <StackedChart key={v.id} view={v} active={active} onFilter={onFilter} />;
        if (v.type === "compare") return <CompareChart key={v.id} view={v} market={market} />;
        return null;
      })}
    </div>
  );
}
