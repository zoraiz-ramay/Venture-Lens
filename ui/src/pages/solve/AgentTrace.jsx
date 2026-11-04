import React from "react";
import { iconCircle, iconError, iconSuccess } from "@siemens/ix-icons/icons";
import { IxSpinner } from "@siemens/ix-react";
import Icon from "../../components/Icon.jsx";

/* "How this was answered": the agent team's trace — each role, what it did, how long it took.
   Collapsed by default; the answer is the numbers, this is how to audit them. While the job runs,
   the steps are read from what has arrived so far (the plan, then Siemens' records, then the
   market), so the summary line always says what is happening now. */

const LABELS = {
  interpreter: "Understood the question",
  siemens_records: "Counted Siemens' records",
  market: "Asked the market (Tracxn)",
  analyst: "Chose the charts and wrote the summary",
  verifier: "Checked Siemens relationships",
};
const NOW = {
  interpreter: "reading the question",
  siemens_records: "counting Siemens' records",
  market: "asking the market",
  analyst: "choosing the charts",
  verifier: "checking relationships",
};
const STATUS_WORD = { done: "Done", skipped: "Skipped", failed: "Failed", running: "Working", pending: "Waiting" };

function liveSteps(view, running) {
  const s = view.siemens;
  const at = (ready, before) => (ready ? "done" : before ? "running" : "pending");
  return [
    { role: "interpreter", status: at(!!view.plan, true), summary: view.plan?.restated || "" },
    { role: "siemens_records", status: at(!!s, !!view.plan),
      summary: s ? `${s.total} of ${s.checked ?? "the"} records matched` : "" },
    { role: "market", status: running ? at(false, !!s) : "done", summary: "" },
    { role: "analyst", status: running ? "pending" : "done", summary: "" },
  ];
}

function StatusIcon({ status }) {
  if (status === "running") return <IxSpinner size="xx-small" aria-hidden="true" />;
  const icon = status === "done" ? iconSuccess : status === "failed" ? iconError : iconCircle;
  return <span className={`viz-step-icon ${status}`} aria-hidden="true"><Icon icon={icon} size={16} /></span>;
}

// The backend re-sends the whole trace each time a stage lands, and lists only stages that have
// finished; while it runs, the stages still to come are added from what has arrived.
function stepsOf(view, running) {
  const sent = Array.isArray(view.agents) ? view.agents : [];
  if (!running) return sent.length ? sent : liveSteps(view, false);
  const seen = new Set(sent.map((x) => x.role));
  return [...sent, ...liveSteps(view, true).filter((x) => !seen.has(x.role))];
}

export default function AgentTrace({ view, running }) {
  const steps = stepsOf(view, running);
  const current = steps.find((x) => x.status === "running");
  const ms = steps.reduce((a, x) => a + (x.ms || 0), 0);
  const head = running
    ? `How this is being answered — ${current ? NOW[current.role] || "working" : "starting"}…`
    : `How this was answered · ${steps.length} steps${ms ? ` · ${(ms / 1000).toFixed(1)}s` : ""}`;
  return (
    <details className="viz-trace">
      <summary>{head}</summary>
      <ol aria-label="Steps of the answer">
        {steps.map((x, i) => (
          <li key={`${x.role}-${i}`} className={`viz-step ${x.status}`}>
            <StatusIcon status={x.status} />
            <span className="viz-step-role">{x.label || LABELS[x.role] || x.role}</span>
            <span className="sr-only">{STATUS_WORD[x.status] || x.status}</span>
            {x.ms != null && <span className="viz-step-ms">{x.ms < 1000 ? `${x.ms} ms` : `${(x.ms / 1000).toFixed(1)} s`}</span>}
            {x.summary && <span className="viz-step-sum">{x.summary}</span>}
          </li>
        ))}
      </ol>
    </details>
  );
}
