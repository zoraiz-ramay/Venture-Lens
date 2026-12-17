import React, { useId, useRef } from "react";
import { iconArrowRight, iconCheck, iconRocket } from "@siemens/ix-icons/icons";
import Icon from "../../components/Icon.jsx";

/* The advanced search, run from a basic profile: one square, coloured tile under the rail, the whole of
   it the button. Clicked, the same square becomes the run: a progress bar, and below it what the agents
   are doing, written one line at a time as each starts and ticked as it finishes, so a reviewer can keep
   reading the profile — it stays on screen until the advanced result replaces it.

   Progress is read from the job's partial result (api/jobs.py): each part of the evaluation is
   stored as it lands, so a step is done when its part has arrived. Nothing is estimated from time;
   the bar moves when the work does. The steps are in the order the pipeline usually finishes them
   (core/pipeline.py), but they run concurrently, so a later one can tick before an earlier one.

   The first step is not research: an advanced search of a company whose basic run is on the page
   starts from that run's profile, summary and tool match (core/pipeline.evaluate `basis`) and adds
   what it lacks. It used to read "Researching the company again", and did. */
export const STEPS = [
  { id: "research", label: "Starting from the profile already researched",
    done: (p) => Boolean(p.summary) && p.profile_researching === false },
  { id: "verify", label: "Checking its claims against independent sources", done: (p) => "verification" in p },
  { id: "fit", label: "Matching Siemens tools to what it does", done: (p) => "fit" in p },
  { id: "trend", label: "Analysing the market: trend, size and competitors", done: (p) => "trend" in p },
  { id: "traction", label: "Scoring traction: funding, customers, revenue and people", done: (p) => "traction" in p },
  { id: "team", label: "Scoring the team and its ecosystem", done: (p) => "team_ecosystem" in p },
  { id: "market", label: "Scoring the market", done: (p) => "market" in p },
  { id: "routes", label: "Assessing Empower, Connect and Collaborate for every department",
    done: (p) => "departments" in p || "assessment" in p },
  { id: "route", label: "Recommending a route", done: (p) => "routing" in p },
];

/** {steps: [{id, label, state: done|running|pending}], pct, finished} for a job, or null. */
export function advancedProgress(job) {
  if (!job) return null;
  const finished = Boolean(job.result);
  const p = job.partial || {};
  const started = job.status === "running" || finished;
  let current = false;
  const steps = STEPS.map((s) => {
    const done = finished || s.done(p);
    // Every unfinished step is under way at once (the branches are concurrent); the first one is
    // the one named as "now", so the list reads as one thing happening rather than nine.
    const state = done ? "done" : started && !current ? "running" : "pending";
    if (state === "running") current = true;
    return { ...s, state };
  });
  const n = steps.filter((s) => s.state === "done").length;
  return { steps, finished, queued: job.status === "queued", pct: finished ? 100 : Math.round((100 * n) / STEPS.length) };
}

/* The order the log is written in: each step joins it when it finishes, in the order it finished, and
   the step under way is the last line. A fixed order would put a tick under a step still running
   (the branches are concurrent and trend often lands before verification). Remembered across renders;
   on a page reloaded mid-run, the steps already done are written in pipeline order. */
function useLog(progress) {
  const order = useRef([]);
  if (!progress) return [];
  for (const s of progress.steps) if (s.state === "done" && !order.current.includes(s.id)) order.current.push(s.id);
  const byId = Object.fromEntries(progress.steps.map((s) => [s.id, s]));
  const now = progress.steps.find((s) => s.state === "running");
  return [...order.current.map((id) => byId[id]).filter(Boolean), ...(now ? [now] : [])];
}

export default function AdvancedRun({ job, busy = false, disabled = false, onRun, hint = true }) {
  const progress = advancedProgress(job);
  const log = useLog(progress);
  const subId = useId();
  const failed = job?.status === "error";
  if (!progress || failed) {
    const action = busy ? "Starting…" : failed ? "Run advanced search again" : "Run advanced search";
    // A card, not a slab of colour: the dark surface lit by the accent, what it does in words, and one
    // solid call to action at its foot. The action's words are the button's name.
    return (
      <div className="adv-run">
        <button type="button" className="adv-tile" disabled={busy || disabled} onClick={onRun} aria-label={action}
          aria-describedby={subId}>
          <span className="adv-tile-top" aria-hidden="true">
            <span className="adv-tile-icon"><Icon icon={iconRocket} size={20} /></span>
            <span className="adv-tile-chip">≈ 2 min</span>
          </span>
          <span className="adv-tile-body">
            <span className="adv-tile-title" aria-hidden="true">Advanced search</span>
            <span className="adv-tile-sub" id={subId}>Adds Scoring &amp; Fit and Market &amp; Risk. You can keep reading meanwhile.</span>
          </span>
          <span className="adv-tile-cta" aria-hidden="true">
            {busy ? <span className="spinner" /> : null}{action}{busy ? null : <Icon icon={iconArrowRight} size={14} />}</span>
        </button>
        {(failed || (hint && disabled)) && <p className="adv-run-hint">
          {failed ? <span role="alert">The advanced search stopped: {job.error || "an error occurred"}.</span>
            : "Available once this profile has finished loading."}</p>}
      </div>
    );
  }
  const now = progress.steps.find((s) => s.state === "running");
  const done = progress.steps.filter((s) => s.state === "done").length;
  return (
    <div className="adv-run">
      <div className="adv-tile running" aria-live="polite">
        <div className="adv-run-head">
          <p className="adv-run-title">Advanced search</p>
          <span className="adv-run-pct" aria-hidden="true">{progress.pct}%</span>
        </div>
        <div className="adv-bar" role="progressbar" aria-label="Advanced search progress" aria-valuemin={0} aria-valuemax={100}
          aria-valuenow={progress.pct} aria-valuetext={`${progress.pct}%${now ? `, ${now.label}` : ""}`}>
          <span style={{ width: `${Math.max(progress.pct, 4)}%` }} />
        </div>
        <p className="adv-run-now" role="status">
          {progress.finished ? "Done: opening the advanced result…"
            : progress.queued ? "Waiting for a free slot: other evaluations are running."
              : `Step ${Math.min(done + 1, STEPS.length)} of ${STEPS.length}`}</p>
        {log.length > 0 && (
          <ol className="adv-steps" aria-label="What the agents are doing">
            {log.map((s) => (
              <li key={s.id} className={s.state}>
                <span className="adv-step-mark" aria-hidden="true">
                  {s.state === "done" ? <Icon icon={iconCheck} size={12} /> : <span className="spinner" />}
                </span>
                <span>{s.state === "running" ? `${s.label}…` : s.label}</span>
                <span className="sr-only">{s.state === "done" ? " (done)" : " (in progress)"}</span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}
