import React from "react";
import { iconSearch } from "@siemens/ix-icons/icons";
import Icon from "../../components/Icon.jsx";

/* Scoring & Fit and Market & Risk on a basic search's profile. A basic search researches the company
   only (core/pipeline.py depth="basic"); the scoring, the Siemens fit and the market analysis are the
   advanced search's, so this view offers it rather than an empty score. */
const WHAT = {
  "Scoring & Fit": "the six scored dimensions, Siemens fit for every department, traction and the recommended pillar",
  "Market & Risk": "the market, its trend and size, competitors and the risks",
};

export default function AdvancedSearch({ view, company, busy, onRun }) {
  return (
    <section className="advanced-search" aria-labelledby="advanced-search-title">
      <h2 id="advanced-search-title">{view} needs an advanced search</h2>
      <p className="muted">This profile came from a basic search, which researches the company itself. An advanced search
        of {company || "this startup"} adds {WHAT[view] || "scoring and the market"}. It takes a minute or two.</p>
      <button type="button" className="search-assess advanced-run" disabled={busy} onClick={onRun}>
        <Icon icon={iconSearch} size={16} />{busy ? "Starting…" : "Run advanced search"}</button>
    </section>
  );
}
