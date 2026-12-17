import React, { useEffect, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { iconArrowLeft, iconRefresh, iconStar, iconStarFilled } from "@siemens/ix-icons/icons";
import { useResearch } from "../research.jsx";
import { api, evaluateStream } from "../api.js";
import { useApp } from "../state.jsx";
import ErrorBox from "../components/ErrorBox.jsx";
import Icon from "../components/Icon.jsx";
import DegradedNotice from "../components/DegradedNotice.jsx";
import ProfileLayout from "./profile/ProfileLayout.jsx";
import { ZorroProvider } from "../components/zorro/Zorro.jsx";
import OverviewTab from "./profile/OverviewTab.jsx";
import HeaderLinks from "./profile/HeaderLinks.jsx";
import ScoringTab from "./profile/scoring/ScoringTab.jsx";
import MarketTab from "./profile/MarketTab.jsx";
import AdvancedSearch from "./profile/AdvancedSearch.jsx";
import AdvancedRun from "./profile/AdvancedRun.jsx";
import EvidenceTab from "./profile/EvidenceTab.jsx";
import { DEFAULT_VIEW, SCORING_ON_PROFILE, viewById } from "./profile/sections.js";
import { dropFiller } from "./profile/text.js";

/* `position` is this run's place in the shared evaluation queue (api/flight.py): set while other
   reviewers' runs hold every slot, 0 once it has started. Waiting in line and running are different
   states, and a spinner that says "evaluating" while nothing has started yet hides the queue. */
function SkeletonProfile({ name, position, basic }) {
  return (
    <div>
      <div className="panel">
        <p style={{ margin: 0 }} role="status" aria-live="polite"><span className="spinner" aria-hidden="true" />{" "}
          {position > 0
            ? <>Queued: <strong>{name}</strong> is {position === 1 ? "next to start" : `number ${position} in line`}.
                Other evaluations are running; this one starts automatically.</>
            : basic
              ? <>Finding <strong>{name}</strong>. The profile opens as soon as the company is found, and its people,
                  funding, customers and Siemens Fit fill in as they are researched.</>
              : <>Evaluating <strong>{name}</strong> —
                running Input → Enrich → Verify → Structure → Score → Review → Route. This can take a minute or two.</>}
        </p>
      </div>
      <div className="skel" style={{ height: 84, marginBottom: 12 }} />
      <div className="grid2">
        <div className="skel" style={{ height: 200 }} />
        <div className="skel" style={{ height: 200 }} />
      </div>
    </div>
  );
}

/* A branch of the pipeline that has not finished yet.
   Deliberately distinct from every view's own empty state: "no competitors found" and "we have
   not looked yet" are opposite readings, and while an evaluation streams the second one is true. */
function StillRunning({ what }) {
  return (
    <div className="panel">
      <p className="muted" style={{ margin: 0 }} role="status" aria-live="polite">
        <span className="spinner" aria-hidden="true" /> {what} is still running. This section fills
        in as soon as it finishes — the profile beside it is already complete.
      </p>
    </div>
  );
}

/* ---------------- page ---------------- */
export default function Profile() {
  const { id } = useParams();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const { watchlist, toggleWatch, setDockCtx, setDockOpen } = useApp();
  const [res, setRes] = useState(null);
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const research = useResearch();
  const jobId = params.get("job");
  const job = research.jobs.find((j) => j.id === jobId);
  const evalName = params.get("name") || "";
  // Normalised: a permalink to a view the profile no longer shows (Scoring & Fit, while scoring is
  // the advanced evaluation's) opens the first view rather than rendering a view the rail lacks.
  const tab = viewById(params.get("tab") || DEFAULT_VIEW).id;
  const runId = id === "new" ? job?.result?.run_id || null : Number(id);
  /* A refresh carries the run it started from (`from`), for two things the new run cannot give
     until it exists.
     - What the reviewer owns on this company — Zorro's canvas, their own figures and team edits —
       is read through a run of it (they are filed under the company, api/store.py my_canvas). The
       canvas used to come up empty for the whole refresh: the charts Zorro had drawn looked lost,
       and a reviewer asked for them again.
     - The page itself. Finding the company again takes 10-40s, and the profile on screen was
       replaced by a loading skeleton for all of it. The refreshed run is held back until it has a
       profile to show (`held`); until then the reviewer keeps reading the one they have. */
  const refreshOf = id === "new" ? Number(params.get("from")) || null : null;
  const ownRunId = runId ?? refreshOf;
  const held = (shown) => Boolean(refreshOf && shown && !shown.streaming && shown.run_id === refreshOf);
  const refreshPending = held(res) && Boolean(job) && !job.result && job.status !== "error";

  const refreshData = async () => {
    if (!res || refreshing) return;
    setRefreshing(true);
    try {
      // A refresh re-evaluates for every department, legacy runs included, and carries the
      // earlier runs' sourced evidence forward (core/carry_forward.py).
      // At the depth the run on screen has: refreshing a basic profile must not cost an advanced run.
      const [j] = await research.start({ names: [res.company], refresh: true, depth: res.depth === "basic" ? "basic" : "advanced" });
      const from = res.run_id ?? runId;      // the run being refreshed (see `refreshOf`)
      nav(`/startup/new?name=${encodeURIComponent(res.company)}&job=${j.id}${from ? `&from=${from}` : ""}`, { replace: true });
    } catch (e) {
      setError(e.message);
    } finally {
      setRefreshing(false);
    }
  };

  /* A basic run's advanced search, on request. It runs as a job while the basic profile stays on
     screen; its id rides in `?adv=` so a reload keeps showing its progress, and when it finishes the
     page opens the advanced run in its place. */
  const [advancing, setAdvancing] = useState(false);
  const advJobId = params.get("adv");
  const advJob = research.jobs.find((j) => j.id === advJobId) || null;
  const runAdvanced = async () => {
    if (!res || advancing) return;
    setAdvancing(true);
    try {
      const [j] = await research.start({ names: [res.company], depth: "advanced" });
      setParams((old) => { const next = new URLSearchParams(old); next.set("adv", j.id); return next; }, { replace: true });
    } catch (e) {
      setError(e.message);
    } finally {
      setAdvancing(false);
    }
  };
  const advRunId = advJob?.result?.run_id;
  useEffect(() => {
    if (advRunId) nav(`/startup/${advRunId}?tab=${encodeURIComponent(tab)}`, { replace: true });
  }, [advRunId]);               // eslint-disable-line react-hooks/exhaustive-deps

  const ageDays = (() => {
    const ts = res?.run_created_at;
    if (!ts) return null;
    const d = (Date.now() - new Date(ts).getTime()) / 86400000;
    return d >= 0 ? d : null;
  })();

  /* The run already on screen. When a streamed evaluation finishes we rewrite the URL from
     /startup/new to /startup/:run_id, which changes `id` and re-runs this effect — and without
     this guard that would throw away a complete profile and re-fetch it from the API. */
  const loadedRunId = useRef(null);

  useEffect(() => {
    if (runId && loadedRunId.current === runId) return;
    let active = true;
    // Not on a refresh of the run on screen: it stays until the refreshed one has a profile.
    if (!held(res)) setRes(null);
    setError("");
    if (id === "new" && evalName) {
      /* Streamed, so the profile appears as soon as the engine has assembled it rather than
         when routing finishes a minute later. Each partial merges into the same object the
         non-streaming path produces, so every view below reads one shape and none of them know
         this happened. `evaluateStream` falls back to api.evaluate on any stream failure. */
      if (!jobId) {
        research.start({ names: [evalName], refresh: params.get("refresh") === "1",
          depth: params.get("depth") === "advanced" ? "advanced" : "basic" })
          .then(([j]) => { if (active) nav(`/startup/new?name=${encodeURIComponent(evalName)}&job=${j.id}`, { replace: true }); })
          .catch((e) => setError(e.message));
      }
    } else if (runId) {
      api.run(runId).then((r) => { if (active) { loadedRunId.current = runId; setRes(r); } })
        .catch((e) => setError(e.message));
    }
    return () => { active = false; };
  }, [id, evalName, jobId]);           // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!job) return;
    let active = true;
    if (job.status === "error") setError(job.error);
    else if (job.result) {
      setRes(job.result);
      if (job.result.run_id) api.run(job.result.run_id).then((r) => { if (active) setRes(r); }).catch(() => {});
    }
    else if (job.partial) setRes((old) => (held(old) && !job.partial.profile ? old : job.partial));
    return () => { active = false; };
  }, [job]);                    // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (res) setDockCtx({ runId, company: res.company });
    return () => setDockCtx(null);
  }, [res]);                    // eslint-disable-line react-hooks/exhaustive-deps

  const p = res?.profile || {};

  if (error) {
    return (
      <div className="empty">
        <div className="big">△</div>
        <h4>Could not load this startup</h4>
        <p>{error}</p>
        <button className="btn secondary" onClick={() => nav("/explore")}>Back to Companies</button>
      </div>
    );
  }
  /* The profile is the first thing worth reading and the first thing the engine finishes, so the
     skeleton holds until it lands rather than flashing a page of em dashes for the seconds
     between the company being resolved and its profile being assembled. */
  if (!res || (res.streaming && !res.profile)) {
    return <SkeletonProfile name={res?.company || evalName || `run #${id}`} position={res?.queue?.position}
      basic={(job?.depth || params.get("depth") || "basic") === "basic" && id === "new"} />;
  }

  /* Merged into the existing query, not replacing it. `setParams({tab})` dropped every other
     parameter — including the `name=` that /startup/new is evaluating — so selecting a group
     mid-run reset the page to a skeleton. */
  const selectView = (v) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    next.set("tab", v);
    return next;
  }, { replace: true });
  // The route verdict is scoring's, so it leaves the header with the Scoring & Fit view.
  const rt = SCORING_ON_PROFILE ? (res.routing || {}) : {};
  // A section the run has not produced YET, which is not the same as a section it produced empty.
  const pending = (section) => Boolean(res.streaming) && !res[section];
  // A basic search fills the Profile view only; its other views offer the advanced search instead.
  const basic = res.depth === "basic" || (res.streaming && job?.depth === "basic");
  const scoringPending = SCORING_ON_PROFILE && pending("score");

  /* The sticky head says what the company is and nothing else: name and route, one line of facts,
     a short summary that opens on request, and where the data came from. The score has its own
     page (Scoring & Fit), the confidence figure was "not available" on every pillar-routed run,
     and the model name was an engine detail — all three left the head. */
  const watching = watchlist.includes(res.company);
  const age = ageDays === null ? "" : ageDays < 0.08 ? "just now" : ageDays < 1 ? `${Math.round(ageDays * 24)}h ago` : `${Math.round(ageDays)}d ago`;
  const stage = String(p["Development stage of your solution"] || "").replace(/\s*\(.*$/s, "").trim();
  // An all-departments run names the department it recommends; a one-department run names the
  // department it was assessed for.
  const deptFact = res.departments ? (res.departments.recommended ? `Best fit: ${res.department?.label}`
    : res.departments.basis === "no_collaborate_match" ? "No Collaborate match" : "All departments")
    : res.department?.label || "No department (legacy run)";
  // Location is not repeated here: the Profile's Location tile carries it with its provenance
  // (web-sourced or unverified), which a line of plain facts cannot.
  // The department line is the fit assessment's (which department it suits), so it goes with scoring.
  const facts = [SCORING_ON_PROFILE && deptFact, stage].filter(Boolean);
  const summary = dropFiller(res.summary);

  return (
    <div>
      <div className="profile-head">
        <div className="ph-row">
          <div className="ph-logo" aria-hidden="true">{(res.company || "?").slice(0, 1).toUpperCase()}</div>
          <div className="ph-main">
            <div className="ph-titleline">
              <h1 className="ph-title">{res.company}</h1>
              {/* No pillar until routing has run. An empty pill would read as a verdict of
                  nothing rather than as a verdict not yet reached. */}
              {rt.pillar && <span className={`pill ${rt.pillar === "Defer" ? "pill-warn" : rt.pillar === "Pass" ? "pill-neutral" : "pill-ok"}`}>{rt.pillar}</span>}
              {(rt.secondary || []).map((s) => <span key={s} className={`pill ghost ${s}`}>+{s}</span>)}
              {/* Only the competing case earns a place in the headline: a startup that does what a
                  Siemens product already does is a different conversation entirely. */}
              {rt.portfolio_stance?.competes && <span className="pill sfs" title={rt.portfolio_stance.note}>Competes</span>}
              {scoringPending && <span className="muted ph-pending" role="status" aria-live="polite"><span className="spinner" aria-hidden="true" /> assessing…</span>}
            </div>
            <p className="ph-facts">
              {facts.map((f, i) => <span key={i}>{f}</span>)}
              {age && <span className={ageDays > 7 ? "ph-stale" : ""} title={res.run_created_at}>{res.cached ? "Cached · " : ""}Evaluated {age}</span>}
            </p>
            {/* Always in full: the product owner wants everything in the head visible, no "More". */}
            {summary && <p className="ph-desc open">{summary}</p>}
            <HeaderLinks res={res} />
            <div className="ph-badges">
              {/* The product owner took "Web-sourced · verify figures" and "Works with Siemens" out of
                  the head: every figure below carries its own provenance chip, and the Siemens
                  relationship is a Key facts row. */}
              {res.source === "tracxn" && <span className="badge">Tracxn</span>}
              {rt.sfs_relevant && <span className="badge">SFS relevant</span>}
            </div>
          </div>
          {/* One quiet group rather than three outlined boxes: Refresh says what it does on hover
              and spins while it runs; Watch is a toggle whose filled star is its state. */}
          <div className="ph-actions">
            <div className="ph-action-group" role="group" aria-label="Profile actions">
              <button type="button" className={`ph-action${refreshing || refreshPending ? " busy" : ""}`} onClick={refreshData}
                disabled={refreshing || refreshPending}
                title={refreshPending ? "Refreshing: this profile stays until the new one is ready"
                  : "Re-run the full evaluation with fresh data (the old run is kept for history)"}>
                <Icon icon={iconRefresh} size={16} />{refreshing || refreshPending ? "Refreshing…" : "Refresh data"}</button>
              <button type="button" className={`ph-action watch${watching ? " on" : ""}`} aria-pressed={watching}
                onClick={() => toggleWatch(res.company)} title={watching ? "Stop watching this startup" : "Watch this startup for changes"}>
                <Icon icon={watching ? iconStarFilled : iconStar} size={16} />{watching ? "Watching" : "Watch"}</button>
            </div>
            <button type="button" className="ph-back" onClick={() => nav("/explore")}><Icon icon={iconArrowLeft} size={16} />Companies</button>
          </div>
        </div>
      </div>
      <DegradedNotice degraded={res.degraded} />

      {/* Navigation is the rail alone. The pipeline ribbon that used to sit here rendered all
          seven steps as done on every finished run, so it reported nothing a reader could act on
          while costing sticky height on every profile; the Ask tab left with it because the ✦
          Assistant button above opens the same conversation in the dock, from any view. */}
      {/* Zorro, the profile's helper: any view can hand him a figure or a sentence to look into. */}
      <ZorroProvider runId={ownRunId} company={res.company}>
      <ProfileLayout view={tab} onSelectView={selectView}
        railFooter={basic ? <AdvancedRun job={advJob} busy={advancing} disabled={Boolean(res.streaming) || refreshPending} onRun={runAdvanced} /> : null}>
        {/* A view whose branch of the pipeline is still running says so. Rendering its empty
            state instead would report an absence of findings for work that has not happened —
            the same mistake `employees_history_status` exists to prevent, one level up. */}
        {basic && (tab === "Scoring & Fit" || tab === "Market & Risk")
          ? <AdvancedSearch view={tab} company={res.company} busy={advancing} disabled={Boolean(res.streaming) || refreshPending} job={advJob} onRun={runAdvanced} />
          : tab === "Scoring & Fit"
          ? (pending("score") ? <StillRunning what="Scoring and routing" />
            : <ScoringTab res={res} runId={runId} onRefresh={refreshData} onAssessment={(a) => setRes((old) => !old || (old.run_id && old.run_id !== runId) ? old : ({...old,
                ...(a.routing?.status === "assessed" ? {routing:a.routing} : {}),
                ...(a.score?.status === "assessed" ? {score:a.score} : {}),
                ...(a.department_fit?.status === "assessed" ? {department_assessments:{...old.department_assessments,[a.department_fit.department.id]:a.department_fit}} : {}),
              }))} />)
          : tab === "Market & Risk"
            ? (pending("trend") ? <StillRunning what="Market analysis" /> : <MarketTab res={res} />)
            : tab === "Evidence"
              ? (pending("facts") ? <StillRunning what="Evidence collection" />
                : <EvidenceTab res={res} />)
              : <OverviewTab res={res} onOpenView={selectView} basic={basic}
                  onRun={(run) => setRes((old) => (old && !old.streaming && old.run_id === run.run_id ? run : old))} />}
      </ProfileLayout>
      </ZorroProvider>
    </div>
  );
}
