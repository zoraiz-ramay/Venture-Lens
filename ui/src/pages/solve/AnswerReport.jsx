import React, { useEffect, useMemo, useState } from "react";
import { IxButton, IxMessageBar, IxPill } from "@siemens/ix-react";
import { iconDownload } from "@siemens/ix-icons/icons";
import { Loading } from "../../components/widgets.jsx";
import StatCard from "./StatCard.jsx";
import ViewCharts from "./ViewCharts.jsx";
import ResultTable from "./ResultTable.jsx";
import MarketReport from "./MarketReport.jsx";
import AgentTrace from "./AgentTrace.jsx";
import NarrowBox from "./NarrowBox.jsx";
import { answerCsv, csvName, downloadCsv, viewsOf } from "./answerData.js";

/* The answer to a counting or listing question, as a report: the number (computed in code from
   Siemens' records), a few sentences, the charts the analyst chose, the startups behind the number,
   the market, how it was answered, and a box to narrow it. Numbers lead and text stays short.

   While the job runs the same layout is drawn with placeholders, so nothing jumps when the market
   lands. A bar or segment filters the table; the filter is shown, with Clear, right above it. */

function Skeleton({ lines = 3, label }) {
  return (
    <div className="viz-card viz-skeleton" aria-hidden={label ? undefined : "true"}>
      {label && <Loading text={label} />}
      {Array.from({ length: lines }, (_, i) => <span key={i} className="viz-skel-line" style={{ width: `${90 - i * 17}%` }} />)}
    </div>
  );
}

export default function AnswerReport({ s, view, records, marketRows, selected, onToggle, details }) {
  const siemens = view.siemens;
  const running = s.running;
  const done = s.job.status === "complete";
  const { stat, charts } = useMemo(() => viewsOf(view, { running }), [view, running]);
  const [filter, setFilter] = useState(null);
  // A narrowing or a re-check replaces the records the charts count; a filter picked before may no
  // longer mean anything, so it is dropped. Keyed on what changed, not on the object: a running
  // job is re-polled every second and a half, and each poll is a new object.
  const basis = `${siemens?.total}|${JSON.stringify(view.narrowed || null)}`;
  useEffect(() => { setFilter(null); }, [basis]);
  const rows = useMemo(() => (filter ? records.filter(filter.match) : records), [records, filter]);
  const narrative = view.narrative?.text;

  return (
    <div className="viz-report">
      {stat ? <StatCard stat={stat} market={view.market} marketPending={!view.marketDone} />
        : <Skeleton lines={3} label="Counting Siemens' records…" />}
      {narrative && <p className="viz-narrative">{narrative}</p>}
      {!narrative && running && <div className="viz-narrative viz-skeleton" aria-hidden="true">
        <span className="viz-skel-line" style={{ width: "92%" }} /><span className="viz-skel-line" style={{ width: "64%" }} /></div>}
      {(view.notes || []).map((n) => <IxMessageBar key={n} type="information" persistent className="solve-note">{n}</IxMessageBar>)}

      {charts.length > 0 && <ViewCharts charts={charts} market={view.market} active={filter?.key} onFilter={setFilter} />}
      {!charts.length && running && <div className="viz-grid"><Skeleton lines={4} /><Skeleton lines={4} /></div>}

      <section className="viz-section" aria-labelledby="solve-rows-title">
        <div className="viz-section-head">
          <h2 id="solve-rows-title">The startups behind the number{siemens ? ` (${records.length})` : ""}</h2>
          <IxButton variant="secondary" icon={iconDownload} disabled={!rows.length}
            onClick={() => downloadCsv(answerCsv(rows), csvName(view.question || s.job.query))}>Export CSV</IxButton>
        </div>
        {filter && (
          <div className="viz-filter" role="status">
            <span>Showing <strong>{rows.length}</strong> of {records.length}</span>
            <IxPill variant="accent" outline>{filter.text}</IxPill>
            <IxButton variant="tertiary" onClick={() => setFilter(null)}>Clear filter</IxButton>
          </div>
        )}
        {!siemens && <Skeleton lines={5} label="Finding the startups…" />}
        {siemens && records.length === 0 && (
          <p className="muted solve-empty">{view.narrowed
            ? "Nothing is left after narrowing. Show all to go back."
            : "No startup in Siemens' records matches this question."}</p>
        )}
        {records.length > 0 && rows.length === 0 && <p className="muted solve-empty">None of these startups is under that bar.</p>}
        {rows.length > 0 && <ResultTable rows={rows} label="Startups in Siemens' records" selected={selected} onToggle={onToggle}
          details={details.byId} onDetails={details.load} />}
      </section>

      <MarketReport market={view.market} companies={marketRows} done={view.marketDone} elapsed={s.elapsed}
        topic={view.plan?.topic} selected={selected} onToggle={onToggle} details={details.byId} onDetails={details.load}
        onVerify={s.verify} verifying={s.verifying} verifyError={s.verifyError} canVerify={done} />

      <AgentTrace view={view} running={running} />

      {siemens && <NarrowBox narrowed={view.narrowed} total={siemens.total} onNarrow={s.narrow} narrowing={s.narrowing}
        error={s.narrowError} ready={done} />}
    </div>
  );
}
