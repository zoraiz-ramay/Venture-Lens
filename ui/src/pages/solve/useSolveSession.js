import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "../../api.js";
import { useResearch } from "../../research.jsx";
import { useAuth } from "../../state.jsx";

/* Which view a job is: a stored result says so itself; while it runs, the plan the worker emits
   first decides, so the count and the Siemens half can render before the market lands. A job with
   neither yet is shown as a problem search — that is what most of them are. */
function kindOf(kind, plan) {
  if (kind === "answer" || kind === "lookup") return kind;
  if (kind) return "find";
  if (["count", "list"].includes(plan?.intent)) return "answer";
  return plan?.intent === "lookup" ? "lookup" : "find";
}

/* One problem search as the page sees it: the background job (research.jsx polls it, so the
   interpretation and the applicants arrive as `partial` before the market is searched), the
   reviewer's draft, and the refinements made on top of the finished result.

   `?job=` names the search; `?new=1` or `?compose=1` asks for an empty brief. With neither, the
   latest search of this session is reopened — leaving the page and coming back should not lose
   a shortlist. */
export function useSolveSession() {
  const [params, setParams] = useSearchParams();
  const research = useResearch();
  const { user } = useAuth();
  const draftKey = `scouting-problem:${user?.oid || "local"}`;
  const fresh = params.has("new") || params.has("compose");
  const jobId = params.get("job");
  const job = fresh ? null
    : (research?.jobs || []).find((j) => (jobId ? j.id === jobId : j.kind === "solve")) || null;

  const [problem, setProblem] = useState(() => sessionStorage.getItem(draftKey) || "");
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState("");
  const [refined, setRefined] = useState(null);
  const [refining, setRefining] = useState(false);
  const [refineError, setRefineError] = useState("");
  const [narrowing, setNarrowing] = useState(false);
  const [narrowError, setNarrowError] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState("");
  const [elapsed, setElapsed] = useState(0);
  const alive = useRef(true);
  const inFlight = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { sessionStorage.setItem(draftKey, problem); }, [problem, draftKey]);
  useEffect(() => { setRefined(null); setRefineError(""); setNarrowError(""); setVerifyError(""); }, [job?.id]);

  const running = !!job && ["queued", "running"].includes(job.status);
  useEffect(() => {
    if (!running) return undefined;
    const started = Date.now();
    setElapsed(0);
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [running, job?.id]);

  const start = async (text) => {
    const brief = String(text ?? problem).trim();
    if (brief.length < 3 || inFlight.current) return;
    inFlight.current = true;
    setStarting(true); setStartError("");
    try {
      const [j] = await research.start({ problem: brief });
      if (alive.current) { setProblem(brief); setParams({ job: j.id }); }
    } catch (e) {
      if (alive.current) setStartError(e.message);
    } finally {
      inFlight.current = false;
      if (alive.current) setStarting(false);
    }
  };

  const refine = async (answers, note = "") => {
    if (!job || job.status !== "complete") return;
    setRefining(true); setRefineError("");
    try {
      const r = await api.solveRefine(job.id, answers, note);
      if (alive.current) setRefined(r);
    } catch (e) {
      if (alive.current) setRefineError(e.message);
    } finally {
      if (alive.current) setRefining(false);
    }
  };

  // Narrowing an answer filters its stored records in code; like a refinement, the reply is the
  // whole result again, so it replaces what is shown. An empty body restores every record.
  const narrow = async (body = {}) => {
    if (!job || job.status !== "complete") return;
    setNarrowing(true); setNarrowError("");
    try {
      const r = await api.solveNarrow(job.id, body);
      if (alive.current) setRefined(r);
    } catch (e) {
      if (alive.current) setNarrowError(e.message);
    } finally {
      if (alive.current) setNarrowing(false);
    }
  };

  // Checking market companies for a Siemens relationship stores what it found into the job's
  // result. The reply is the whole result when the server sends one; otherwise the parts it
  // changed (the market, the views) are laid over what is shown.
  const verify = async (ids) => {
    if (!job || job.status !== "complete") return;
    setVerifying(true); setVerifyError("");
    try {
      const r = await api.solveVerify(job.id, ids);
      if (alive.current) setRefined((cur) => (r?.kind ? r : { ...(cur || job.result || {}), ...r }));
    } catch (e) {
      if (alive.current) setVerifyError(e.message);
    } finally {
      if (alive.current) setVerifying(false);
    }
  };

  const ask = (question, history, ids) => api.solveAsk(job.id, question, history, ids);
  const newProblem = () => setParams({ new: "1" });

  // What to render: the finished (or refined) result, else whatever the job has reported so far.
  const result = refined || job?.result || null;
  const partial = job?.partial || {};
  const view = result
    ? { ...result, kind: kindOf(result.kind, result.plan), applicantsRanked: true, marketDone: true }
    : { kind: kindOf(null, partial.plan), plan: partial.plan || null, siemens: partial.siemens || null,
        agents: partial.agents || null,
        interpretation: partial.interpretation || null, applicants: partial.applicants || null,
        retrieval: partial.retrieval || null,
        applicantsRanked: !!partial.applicants_ranked, market: null, marketDone: false };

  return {
    job, view, result, running, elapsed, problem, setProblem, start, starting, startError,
    refine, refining, refineError, narrow, narrowing, narrowError, verify, verifying, verifyError, ask, newProblem, focusInput: params.has("compose"),
  };
}
