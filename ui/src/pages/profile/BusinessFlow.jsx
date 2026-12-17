import React, { useEffect, useState } from "react";
import { iconCogwheel, iconMoney, iconRocket, iconUserGroup, iconWarning } from "@siemens/ix-icons/icons";
import { api } from "../../api.js";
import ErrorBox from "../../components/ErrorBox.jsx";
import BusinessWheel from "./BusinessWheel.jsx";
import Section from "./Section.jsx";
import { evidenceLabel } from "./scoring/presentation.js";
import { dropFiller } from "./text.js";

/* "How this startup works": the business as a short story a non-specialist can follow — the
   problem, what they offer, how it works, who buys it, how it makes money — one plain sentence
   each (core/business_flow.py). Every sentence cites the run's own research and is checked
   against it on the server; a step the research does not cover is simply not drawn. A sentence
   carries no source names; a small number on it opens its source (BusinessWheel's Ref), and
   hovering the sentence shows the passage it was written from. Written once per run, kept per visit.

   Drawn as a wheel (BusinessWheel.jsx): the company at the hub, the step headings on the rim, and
   the chosen step's sentence beside it — one sentence at a time, at reading size. */
const ICON = { problem: iconWarning, offer: iconRocket, how: iconCogwheel, customers: iconUserGroup, money: iconMoney };
const cache = new Map();
// The request for a run already on its way. A second mount while it is pending — React's dev-mode
// double effect, or the profile re-rendering — waits for it instead of sending another: the first
// view of a run is a model call, and the database held two copies of the flow for eight runs.
// Every mount still hears what the request reports while it runs.
const inflight = new Map();

function loadFlow(runId, onPartial) {
  let entry = inflight.get(runId);
  if (!entry) {
    const hear = new Set();
    entry = { hear, promise: api.runBusinessFlow(runId, (reported) => hear.forEach((f) => f(reported)))
      .finally(() => inflight.delete(runId)) };
    inflight.set(runId, entry);
  }
  if (onPartial) entry.hear.add(onPartial);
  return entry.promise;
}

function numberSources(steps) {
  const list = [];
  const index = new Map();
  const refs = steps.map((s) => s.sources.map((src) => {
    const label = evidenceLabel(src);
    const key = `${label}|${src.url || ""}`;
    if (!index.has(key)) { index.set(key, list.length + 1); list.push({ label, url: src.url || "" }); }
    return index.get(key);
  }));
  return { list, refs: refs.map((r) => [...new Set(r)]) };
}

/* The five steps are written one at a time, so a later one often restates an earlier one: "How it
   makes money" opened with "It develops humanoid robots for industrial and commercial use", word for
   word the offer, and ended with the customers step's "Schaeffler has deployment agreements". A
   clause an earlier step already said is dropped, and a step left with nothing new is not drawn.
   Only removal: the words that remain are the step's own, under the same sources. */
const words = (c) => String(c).toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
const LEADING = new Set(["and", "but", "it", "its", "they", "their", "which", "while", "also"]);
function core(clause) {
  const w = words(clause);
  while (w.length && LEADING.has(w[0])) w.shift();
  return w;
}
function repeats(clause, said) {
  const w = core(clause);
  if (w.length < 3) return false;
  return said.some((prior) => w.filter((x) => prior.has(x)).length / w.length >= 0.85);
}

export function distinctSteps(steps) {
  const said = [];
  return steps.flatMap((step) => {
    const parts = dropFiller(step.text).split(/(;\s+|,\s+(?=(?:and|but|while)\s)|(?<=[.!?])\s+)/);
    let out = "";
    for (let i = 0; i < parts.length; i += 2) {
      const clause = parts[i].trim();
      if (!clause || repeats(clause, said)) continue;
      out += (out ? (parts[i - 1] || " ") : "") + clause;
    }
    for (let i = 0; i < parts.length; i += 2) if (parts[i].trim()) said.push(new Set(core(parts[i])));
    out = out.trim().replace(/[;,]$/, "");
    if (!out) return [];
    out = out.charAt(0).toUpperCase() + out.slice(1);
    return [{ ...step, text: /[.!?]$/.test(out) ? out : `${out}.` }];
  });
}

export default function BusinessFlow({ res }) {
  const runId = res?.run_id ?? null;
  const [state, setState] = useState(() => (cache.has(runId) ? { data: cache.get(runId) } : { loading: runId != null }));
  useEffect(() => {
    // The section can outlive the run it was drawn for (a refresh keeps the page mounted while the
    // run under it changes): a run without an id shows nothing of the last one's, a cached one its own.
    if (runId == null) { setState({}); return undefined; }
    if (cache.has(runId)) { setState({ data: cache.get(runId) }); return undefined; }
    let live = true;
    setState({ loading: true });
    // The steps the run's own research covers arrive first (~4s) and are drawn at once; the ones it
    // leaves out are searched for (~20s) and added when found. Nothing drawn is rewritten.
    loadFlow(runId, (reported) => { if (live && reported?.partial?.steps?.length) setState({ loading: true, partial: reported.partial }); })
      .then((data) => { cache.set(runId, data); if (live) setState({ data }); })
      .catch((e) => { if (live) setState({ error: e.message }); });
    return () => { live = false; };
  }, [runId]);

  const data = state.data;
  const filling = !data && state.partial ? state.partial : null;
  const steps = data?.status === "ok" ? distinctSteps(data.steps) : filling ? distinctSteps(filling.steps) : [];
  const { list, refs } = numberSources(steps);
  return (
    <Section id="profile-how-it-works" className="panel biz-section">
      <h3>How this startup works</h3>
      {runId == null && <p className="muted">Available once the evaluation has finished.</p>}
      {state.loading && !filling && (
        <div className="biz-skeleton" role="status" aria-label="Writing how this startup works">
          <span className="biz-skeleton-wheel" /><span className="biz-skeleton-text" />
        </div>
      )}
      {state.error && <ErrorBox message={state.error} />}
      {data && data.status !== "ok" && <p className="muted" role="status">{data.message}</p>}
      {steps.length > 0 && (
        <BusinessWheel steps={steps} refs={refs} sources={list} company={res?.company || "This startup"} icons={ICON} />
      )}
      {filling && (
        <p className="muted biz-filling" role="status"><span className="spinner" aria-hidden="true" />{" "}
          Still looking for: {(filling.searching || []).join(", ").toLowerCase() || "the remaining steps"}.</p>
      )}
    </Section>
  );
}
