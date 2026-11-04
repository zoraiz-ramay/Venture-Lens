import React from "react";
import { scopeNote } from "./answerData.js";

/* The number the answer leads with. Exactly one hero figure: the count from Siemens' own records,
   computed in code. Under it, what the count is made of (core vs mentions, a slim part-to-whole
   bar with a legend), and beside it the market's figure — always labelled as Tracxn's, and when
   Tracxn could not apply the whole question, saying what it does not account for, so it is never
   read as the answer to the filtered question. */

const fmt = (n) => (typeof n === "number" ? n.toLocaleString("en-GB") : "—");
const PART_TONE = ["var(--viz-level-1)", "var(--viz-level-4)"];

function Parts({ parts }) {
  const total = parts.reduce((a, p) => a + (p.value || 0), 0);
  if (!total) return null;
  const said = parts.map((p) => `${p.value} ${p.label.toLowerCase()}`).join(", ");
  return (
    <div className="solve-stat-parts">
      <div className="viz-split" role="img" aria-label={said}>
        {parts.map((p, i) => p.value > 0 && (
          <span key={p.label} style={{ flexGrow: p.value, background: PART_TONE[i] || "var(--viz-level-5)" }} />
        ))}
      </div>
      <ul className="viz-legend" aria-hidden="true">
        {parts.map((p, i) => (
          <li key={p.label}><span className="viz-key" style={{ background: PART_TONE[i] || "var(--viz-level-5)" }} />
            <strong>{fmt(p.value)}</strong> {p.label}</li>
        ))}
      </ul>
      <p className="muted solve-stat-hint">Core: it is what they do. Mentions it: it comes up in their description.</p>
    </div>
  );
}

export default function StatCard({ stat, market, marketPending }) {
  const sec = stat.secondary;
  const note = sec?.scope === "unfiltered" ? scopeNote(market) || "without your filters" : "";
  // After a relationship check: the stat's own `checked` row when the backend sends one, else
  // the market's record of the check.
  const v = market?.verified;
  const checked = stat.checked || (v ? { value: v.with_relationship, of: v.checked } : null);
  const failed = v?.failed || 0;
  return (
    <section className="viz-card viz-stat" aria-labelledby="solve-stat-title">
      <div className="viz-stat-main">
        <h2 id="solve-stat-title" className="viz-card-title">{stat.title}</h2>
        <p className="viz-hero"><span className="viz-hero-value">{fmt(stat.value)}</span>
          <span className="viz-hero-unit">{stat.unit || "startups"}</span></p>
        <p className="muted solve-stat-hint">In Siemens' records: applications, our evaluations and Xcelerator.</p>
        {(stat.parts || []).length > 0 && <Parts parts={stat.parts} />}
      </div>
      <div className="viz-stat-side">
        {sec && (
          <div className="viz-secondary">
            <span className="viz-secondary-value">{fmt(sec.value)}</span>
            <span className="viz-secondary-label">{sec.label}</span>
            <span className="muted">Tracxn's figure{note ? `, ${note}` : ""}</span>
          </div>
        )}
        {!sec && marketPending && <p className="muted" role="status">Asking Tracxn for the market figure…</p>}
        {!sec && !marketPending && <p className="muted">No market-wide figure for this question.</p>}
        {checked && (
          <div className="viz-secondary">
            <span className="viz-secondary-value">{fmt(checked.value)} <small>of {fmt(checked.of)}</small></span>
            <span className="viz-secondary-label">market startups checked have a sourced Siemens relationship</span>
            {failed > 0 && <span className="muted">{failed} could not be checked</span>}
          </div>
        )}
      </div>
    </section>
  );
}
