import React, { useState } from "react";
import { ExtLink } from "../../../components/widgets.jsx";
import { dedupeEvidence } from "./presentation.js";

/* Cited evidence, each record once, under a human label. The internal field path a record came
   from stays reachable — it is the audit trail — but only in the record's own disclosure, and
   only where a reader audits (`audit`); a criterion's detail panel is read for its reasoning and
   leaves it out, the full trail being one tab away under Evidence. */
export default function EvidenceList({ items, audit = true }) {
  const list = dedupeEvidence(items);
  if (!list.length) return <p className="muted">No startup evidence was cited for this item.</p>;
  return (
    <ul className="evidence-list">
      {list.map((e, i) => (
        <li key={`${e.id || i}-${i}`}>
          <blockquote>{e.quote || e.text}</blockquote>
          <span className="muted">{e.label}</span>{" "}
          {e.url && <ExtLink href={e.url}>Source</ExtLink>}
          {audit && <details className="evidence-audit"><summary>Record path</summary>
            <code>{e.refs.filter(Boolean).join(", ") || "—"}</code></details>}
        </li>
      ))}
    </ul>
  );
}

const LONG = 200;
const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };

/* A quote cut to two lines, whole on request. A research summary or a business-model paragraph
   cited by a Team & Ecosystem criterion runs to five lines or more, and three of them stacked read
   as a wall; the first two carry the point, and the rest is one press away, never removed. */
function Snippet({ e }) {
  const [whole, setWhole] = useState(false);
  const text = e.quote || e.text || "";
  const long = text.length > LONG;
  const label = String(e.label || "").split(" · ")[0];
  return (
    <li className="snippet">
      <span className="snippet-meta">
        {label && <span className="kind-tag">{label}</span>}
        {e.url && <ExtLink href={e.url}>{host(e.url) || "Source"}</ExtLink>}
      </span>
      <q className={long && !whole ? "snippet-text clamped" : "snippet-text"}>{text}</q>
      {long && <button type="button" className="link-btn snippet-more" aria-expanded={whole}
        onClick={() => setWhole(!whole)}>{whole ? "Show less" : "Show the whole quote"}</button>}
    </li>
  );
}

export function EvidenceSnippets({ items, label = "Startup evidence" }) {
  const list = dedupeEvidence(items);
  if (!list.length) return <p className="muted">No startup evidence was cited for this item.</p>;
  return <ul className="snippets" aria-label={label}>{list.map((e, i) => <Snippet key={`${e.id || i}-${i}`} e={e} />)}</ul>;
}
