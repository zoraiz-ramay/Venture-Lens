import React from "react";

/* A value the DB did not have, filled in from web research. Marked so it is never mistaken
   for application data — the source link is the evidence for it.
   `field` names which metric this badge sources (e.g. "employees"), so that when several of
   these sit in the same row a screen reader hears which figure each one backs, not just "web"
   repeated (UI-01). The visible text stays "web" — this is a dense data canvas and the label
   isn't meant to grow — but WCAG 2.5.3 requires the accessible name to still start with the
   visible word, so speech-input users saying "click web" keep matching. */
export default function WebSourced({ src, field }) {
  if (!src) return null;
  /* origin "llm" means no evidence backs this value at all — it came from model knowledge after
     the database and every web pass came back empty (core/profile.py's _recall_* passes). It must
     never wear the "web" chip: that chip is a claim that a page was read. */
  if (src.origin === "llm") {
    return <span className="chip unverified"
      title={`Unverified: recalled from model knowledge, no source found${field ? ` for ${field}` : ""}`}>
      unverified</span>;
  }
  const title = src.url ? `Web-sourced: ${src.url}` : "Web-sourced (no direct link captured)";
  const label = field ? `web — ${field} source` : "web";
  // The no-URL span is inert (no href to follow, nothing to activate), so it gets no role or
  // tabstop — giving it an aria-label would announce a "control" that does nothing. Its visible
  // "web" text plus the title tooltip is all the non-interactive case needs.
  return src.url
    ? <a className="chip" href={src.url} target="_blank" rel="noreferrer" title={title} aria-label={label}>web</a>
    : <span className="chip" title={title}>web</span>;
}
