import React from "react";
import { DetailFrame } from "./EcosystemDetail.jsx";
import { dealsText } from "./InvestorMap.jsx";
import Refs, { numberSources } from "./SourceRefs.jsx";

/* One investor, opened from its column or the map: what it has put into the sector (the Team
   agent's survey — the rounds it backed, each with its own source) and who it is (the funding
   lookup's investor profile). Sources are superscript numbers, not lines of links. Only what those
   lookups hold is shown; a part neither has is left out rather than written for the card. */

export { findByName as findInvestor } from "./ecosystem.js";

export default function InvestorDetail({ name, industry, company, survey, profile, backs, onClose }) {
  const field = industry || "this sector";
  const rounds = survey?.rounds || [];
  const facts = profile ? [["Type", profile.type_detail || profile.type], ["Based in", profile.hq], ["Invests in", profile.focus],
    ["Portfolio", (profile.portfolio || []).join(", ")]].filter(([, v]) => v) : [];
  const { refs, list } = numberSources([...rounds.map((r) => r.sources), rounds.length ? [] : survey?.sources, profile?.sources]);
  const surveyRefs = refs[rounds.length];
  const profileRefs = refs[rounds.length + 1];
  return (
    <DetailFrame title={name} onClose={onClose}>
      {(backs || survey?.backs_company) && <span className="inv-tag">Backs {company || "this startup"}</span>}
      {survey && (
        <div className="inv-block">
          <span className="eyebrow">In {field}</span>
          <p className="inv-figure">{survey.total || "Amount not disclosed"}
            {survey.deals && <span className="muted"> · {dealsText(survey.deals)}</span>}<Refs nums={surveyRefs} list={list} /></p>
          {rounds.length > 0 ? (
            <>
              {/* The rounds the total adds up — each one's full size, since a share of it is rarely published. */}
              <p className="inv-basis">The full size of each {field} round it joined{survey.as_of ? `, ${survey.as_of}` : ""}.
                {" "}Its own share is rarely published.</p>
              <ul className="inv-rounds">
                {rounds.map((r, i) => (
                  <li key={i}><strong>{r.company}</strong> {r.amount}{r.date && <span className="muted"> · {r.date}</span>}
                    {r.lead && <span className="inv-lead">Lead</span>}<Refs nums={refs[i]} list={list} /></li>
                ))}
              </ul>
            </>
          ) : (survey.basis || survey.as_of) && <p className="inv-basis">{[survey.basis, survey.as_of].filter(Boolean).join(" · ")}</p>}
        </div>
      )}
      {facts.length > 0 && (
        <div className="inv-block">
          <dl className="inv-facts">{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
          <Refs nums={profileRefs} list={list} />
        </div>
      )}
      {!survey && !facts.length && <p className="muted">The agents have not found more on {name} yet.</p>}
    </DetailFrame>
  );
}
