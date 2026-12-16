import React from "react";
import AdvancedRun from "./AdvancedRun.jsx";

/* Scoring & Fit and Market & Risk on a basic search's profile. A basic search researches the company
   and its Siemens Fit (core/pipeline.py depth="basic"); the scoring and the market analysis are the
   advanced search's, so this view offers it rather than an empty score. */
const WHAT = {
  "Scoring & Fit": "the total score with traction, Team & Ecosystem and the market score, beside the Siemens Fit the profile already shows",
  "Market & Risk": "the market, its trend and size, competitors and the risks",
};

export default function AdvancedSearch({ view, company, busy, disabled, job, onRun }) {
  return (
    <section className="advanced-search" aria-labelledby="advanced-search-title">
      <h2 id="advanced-search-title">{view} needs an advanced search</h2>
      <p className="muted">This profile came from a basic search, which researches the company and its Siemens Fit. An advanced search
        of {company || "this startup"} adds {WHAT[view] || "scoring and the market"}. It takes a minute or two.</p>
      {/* The same run, and the same progress, as the button under the rail. */}
      <AdvancedRun job={job} busy={busy} disabled={disabled} onRun={onRun} hint={false} />
    </section>
  );
}
