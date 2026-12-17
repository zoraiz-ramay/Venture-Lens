import React, { useEffect, useRef, useState } from "react";
import { iconCheck } from "@siemens/ix-icons/icons";
import { api } from "../../api.js";
import { RingGauge } from "../../components/charts.jsx";
import Icon from "../../components/Icon.jsx";
import Section from "./Section.jsx";

/* Siemens Fit while it is being assessed. A basic search returns when the profile is researched;
   the three routes for every department are assessed afterwards (core/pipeline.assess_fit), so the
   box says how far that has got instead of holding the whole page back for it: a ring that fills as
   steps finish, and under it what is being worked on — each finished step ticked in the order it
   finished, each one under way with a spinner (the three routes are matched at the same time).

   Nothing is estimated from the clock. The first two steps are read off the run on the page (its
   profile is researched once it is stored; its tool match once `fit` has landed); the rest are the
   steps the server reports on every poll (api/main.py run_siemens_fit). */
export const FIT_STEPS = [
  { id: "research", label: "Researching the company profile" },
  { id: "tools", label: "Matching Siemens tools to what it does" },
  { id: "concepts", label: "Reading the research: what it builds, for whom, in which industries" },
  { id: "empower", label: "Empower: Siemens tools it could build on" },
  { id: "connect", label: "Connect: Xcelerator Marketplace offerings it complements" },
  { id: "collaborate", label: "Collaborate: what each department needs" },
  { id: "route", label: "Choosing the best route" },
];
const ON_PAGE = ["research", "tools"];

/** {steps: [{id, label, state: done|running|pending, detail}], pct, queued} for a basic run. */
export function fitProgress(res, reported) {
  const server = reported?.steps || {};
  const stored = !res.streaming;
  const state = (id) => {
    if (id === "research") return stored ? "done" : "running";
    // The tool match runs beside the profile research and is part of the stored run.
    if (id === "tools") return stored || res.fit ? "done" : "running";
    return server[id]?.state || "pending";
  };
  const steps = FIT_STEPS.map((s) => ({ ...s, state: state(s.id), detail: server[s.id]?.detail || "" }));
  const done = steps.filter((s) => s.state === "done").length;
  return { steps, pct: Math.round((100 * done) / steps.length), queued: server.queue?.state === "running",
    finished: [...ON_PAGE.filter((id) => state(id) === "done"), ...(reported?.finished || []).filter((id) => id !== "queue")] };
}

/* The run's Siemens Fit: asks for it once the run is stored, hears its steps, and hands back the
   run with its assessment when it is done. `status` is "none" where there is nothing to assess. */
export function useSiemensFit(runId, onRun) {
  const [state, setState] = useState({});
  const [attempt, setAttempt] = useState(0);
  const deliver = useRef(onRun);
  deliver.current = onRun;
  useEffect(() => {
    // No run to assess (yet, or any more): nothing of an earlier run's progress is shown for it.
    if (runId == null) { setState((s) => (Object.keys(s).length ? {} : s)); return undefined; }
    let live = true;
    setState({});
    api.runSiemensFit(runId, (reported) => { if (live) setState({ reported }); })
      .then((out) => (out?.status === "done" ? api.run(runId) : null))
      .then((run) => {
        if (!live) return;
        if (run?.assessment) { setState({ run }); deliver.current?.(run); } else setState({ status: "none" });
      })
      .catch((e) => { if (live) setState({ error: e.message }); });
    return () => { live = false; };
  }, [runId, attempt]);
  return [state, () => setAttempt((n) => n + 1)];
}

export default function FitProgress({ res, reported, error, onRetry }) {
  const progress = fitProgress(res, reported);
  const byId = Object.fromEntries(progress.steps.map((s) => [s.id, s]));
  const running = progress.steps.filter((s) => s.state === "running");
  const lines = [...progress.finished.map((id) => byId[id]).filter(Boolean), ...running];
  const now = progress.queued ? "Waiting for a free slot: other evaluations are running"
    : running.length ? running.map((s) => s.label).join("; ") : "Starting";
  return (
    <Section id="profile-siemens-fit" className="panel score-card fit-progress">
      <div className="score-card-head"><h3>Siemens Fit</h3></div>
      {error ? (
        <div className="fit-progress-error">
          <p role="alert">Siemens Fit could not be assessed: {error}</p>
          <button type="button" className="btn secondary" onClick={onRetry}>Assess again</button>
        </div>
      ) : (
        <>
          <div className="fit-progress-ring" role="progressbar" aria-label="Siemens Fit assessment" aria-valuemin={0}
            aria-valuemax={100} aria-valuenow={progress.pct} aria-valuetext={`${progress.pct}%, ${now}`}>
            <RingGauge value={progress.pct} size={104} color="var(--chart-fit)" center={`${progress.pct}%`} sub="assessing"
              label={`Siemens Fit is being assessed: ${progress.pct}%`} />
          </div>
          <p className="fit-progress-now" role="status">
            {progress.queued ? "Waiting for a free slot: other evaluations are running."
              : res.streaming ? "Starts when the profile is researched." : "The profile is ready. You can keep reading."}</p>
          <ol className="adv-steps fit-steps" aria-label="What is being assessed">
            {lines.map((s) => (
              <li key={s.id} className={s.state}>
                <span className="adv-step-mark" aria-hidden="true">
                  {s.state === "done" ? <Icon icon={iconCheck} size={12} /> : <span className="spinner" />}
                </span>
                <span>{s.state === "running" ? `${s.label}…` : s.label}
                  {s.detail && <span className="fit-step-detail"> {s.detail}</span>}</span>
                <span className="sr-only">{s.state === "done" ? " (done)" : " (in progress)"}</span>
              </li>
            ))}
          </ol>
        </>
      )}
    </Section>
  );
}
