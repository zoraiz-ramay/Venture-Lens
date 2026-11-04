import React from "react";
import { IxToggleButton } from "@siemens/ix-react";
import { iconAi } from "@siemens/ix-icons/icons";
import Icon from "../../components/Icon.jsx";
import { Loading } from "../../components/widgets.jsx";
import { RELATIONSHIPS, STAGES } from "./labels.js";

/* The question, and how it was understood, in sentences rather than a wall of chips: what is
   being counted, the assumptions the interpreter made, and — when the question could be read two
   ways — the choice, as small chips. Choosing one asks again with the choice spelled out, so the
   count is always computed from a question the reviewer agreed to. */

const VERB = { count: "Counting", list: "Listing", find: "Finding", compare: "Comparing", lookup: "Looking up" };
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const joinWith = (items, word) => (items.length < 2 ? items.join("")
  : `${items.slice(0, -1).join(", ")} ${word} ${items[items.length - 1]}`);

export function understood(plan) {
  if (!plan) return "";
  if (plan.intent === "lookup") return plan.company ? `Looking up ${plan.company}.` : "";
  const f = plan.filters || {};
  const parts = [`${VERB[plan.intent] || "Finding"} startups${plan.topic ? ` working on ${plan.topic}` : ""}`];
  if (f.countries?.length) parts.push(`in ${joinWith(f.countries, "or")}`);
  if (f.stages?.length) parts.push(`at the ${joinWith(f.stages.map((s) => STAGES[s] || s), "or")} stage`);
  if (f.partnership?.length) parts.push(`seeking ${joinWith(f.partnership.map(cap), "or")}`);
  if (f.siemens_functions?.length) parts.push(`serving ${joinWith(f.siemens_functions, "or")}`);
  if (f.founded_from != null && f.founded_to != null) parts.push(`founded ${f.founded_from}–${f.founded_to}`);
  else if (f.founded_from != null) parts.push(`founded in ${f.founded_from} or later`);
  else if (f.founded_to != null) parts.push(`founded in ${f.founded_to} or earlier`);
  if (f.min_employees != null || f.max_employees != null) {
    parts.push(f.max_employees == null ? `with at least ${f.min_employees} employees`
      : f.min_employees == null ? `with up to ${f.max_employees} employees`
        : `with ${f.min_employees}–${f.max_employees} employees`);
  }
  const rels = (plan.relationships || []).map((k) => `“${RELATIONSHIPS[k] || k}”`);
  if (rels.length) parts.push(`where Siemens' records show ${joinWith(rels, plan.relationship_match === "all" ? "and" : "or")}`);
  return `${parts.join(" ")}.`;
}

export default function QuestionBar({ question, plan, canAsk, onAsk }) {
  const u = plan?.understanding || {};
  const ambiguities = (u.ambiguities || []).slice(0, 2);
  const choose = (a, option) => {
    const q = String(a.question || "").replace(/\?\s*$/, "");
    onAsk(`${question} — ${q}: ${option}`);
  };
  return (
    <section className="solve-qbar" aria-labelledby="solve-qbar-title">
      <h2 id="solve-qbar-title" className="sr-only">Your question</h2>
      <p className="solve-qbar-question">{question}</p>
      {!plan && <Loading text="Reading your question…" />}
      {plan && (
        <div className="solve-qbar-read">
          <span className="solve-ai" aria-hidden="true"><Icon icon={iconAi} size={16} /></span>
          <div>
            <h3 className="solve-qbar-label">How I understood it</h3>
            <p>{understood(plan) || plan.restated}</p>
            {(u.assumptions || []).map((a) => <p key={a} className="muted">{a}</p>)}
            {plan.method === "offline" && <p className="muted">No model was available, so the question was read by its words alone.</p>}
          </div>
        </div>
      )}
      {ambiguities.map((a) => (
        <div key={a.id} className="solve-qbar-choice" role="group" aria-label={a.question}>
          <span>{a.question}</span>
          {(a.options || []).map((o) => (
            // aria-label is required: without an icon, ix-toggle-button names its inner button from
            // the icon name and a screen reader hears "Unknown" (see Interpretation.jsx).
            <IxToggleButton key={o} variant="subtle-primary" aria-label={`${o} — ask again`} disabled={!canAsk}
              onClick={() => choose(a, o)}>{o}</IxToggleButton>
          ))}
        </div>
      ))}
    </section>
  );
}
