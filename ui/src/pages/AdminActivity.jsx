import React from "react";
import { useNavigate } from "react-router-dom";
import { useShowMore } from "../components/ShowMore.jsx";
import { duration } from "../components/widgets.jsx";

/* The admin page's usage tables. Each shows its first ten rows and pages the rest, because the
   lists are uncapped server-side: a cap there silently dropped whoever came eleventh. */

const stamp = (iso) => (iso || "").slice(0, 16).replace("T", " ");

const onActivate = (go) => (e) => {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); }
};

/**
 * Every reviewer who has signed in or searched. A name is a toggle: pressing it narrows "All
 * companies evaluated" to the companies that reviewer checked, pressing it again shows all.
 */
export function Reviewers({ rows, selected, onSelect }) {
  const { visible, control, listId } = useShowMore(rows, { noun: "reviewers" });
  return (
    <div className="panel">
      <h3>Reviewers ({rows.length})</h3>
      {rows.length === 0 ? (
        <p className="muted" style={{ fontSize: 12 }}>Nobody has signed in yet.</p>
      ) : (
        <>
          <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>
            Select a reviewer to see the companies they checked.
          </p>
          <table className="dtable dense" id={listId}>
            <thead>
              <tr><th>Reviewer</th><th>Sign-ins</th><th>Searches</th><th>Companies</th>
                <th>Last sign-in</th></tr>
            </thead>
            <tbody>
              {visible.map((u) => {
                const on = selected === u.oid;
                return (
                  <tr key={u.oid} className={on ? "selected" : undefined} style={{ cursor: "default" }}>
                    <td>
                      <button type="button" className="link-btn" aria-pressed={on}
                        onClick={() => onSelect(on ? null : u.oid)}>
                        {u.upn || u.oid}
                      </button>
                    </td>
                    <td>{u.sign_ins || 0}</td>
                    {/* Someone who signed in and never searched is a real row, so the search
                        columns need an empty state rather than a misleading 0. */}
                    <td>{u.searches || "—"}</td>
                    <td>{u.companies || "—"}</td>
                    <td>{stamp(u.last_sign_in) || "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {control}
        </>
      )}
    </div>
  );
}

export function TopCompanies({ rows }) {
  const nav = useNavigate();
  const { visible, control, listId } = useShowMore(rows, { noun: "companies" });
  const open = (name) => nav(`/startup/new?name=${encodeURIComponent(name)}`);
  return (
    <div className="panel">
      <h3>Most-searched companies</h3>
      {rows.length === 0 ? (
        <p className="muted" style={{ fontSize: 12 }}>Nothing searched yet.</p>
      ) : (
        <>
          <table className="dtable dense" id={listId}>
            <thead><tr><th>Company</th><th>Searches</th></tr></thead>
            <tbody>
              {visible.map((c) => (
                // tabIndex + onKeyDown: a plain <tr onClick> has no keyboard path (UI-12).
                <tr key={c.company} tabIndex={0} onClick={() => open(c.company)}
                  onKeyDown={onActivate(() => open(c.company))}>
                  <td>{c.company}</td>
                  <td>{c.searches}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {control}
        </>
      )}
    </div>
  );
}

/** One row per company, newest evaluation first; `reviewer` (a per_user row) narrows it. */
export function CompaniesEvaluated({ companies, reviewer, onClear }) {
  const nav = useNavigate();
  const names = reviewer ? new Set((reviewer.company_names || []).map((n) => n.toLowerCase())) : null;
  const rows = names ? companies.filter((r) => names.has((r.company || "").toLowerCase())) : companies;
  const who = reviewer ? reviewer.upn || reviewer.oid : "";
  const { visible, control, listId } = useShowMore(rows, { noun: "companies", resetKey: reviewer?.oid ?? "" });
  return (
    <div className="panel">
      <div style={{ display: "flex", alignItems: "baseline", gap: 12, flexWrap: "wrap" }}>
        <h3>{reviewer ? `Companies evaluated by ${who}` : "All companies evaluated"} ({rows.length})</h3>
        {reviewer && (
          <button type="button" className="tool-btn" onClick={onClear}>Show all companies</button>
        )}
      </div>
      {rows.length === 0 ? (
        <p className="muted" style={{ fontSize: 12 }}>
          {reviewer ? `${who} has not checked any company yet.` : "No evaluations stored yet."}
        </p>
      ) : (
        <>
          <div style={{ overflowX: "auto" }}>
            <table className="dtable dense" id={listId}>
              <thead>
                <tr><th>Company</th><th>Pillar</th><th>Score</th><th>HQ</th><th>Evaluated</th></tr>
              </thead>
              <tbody>
                {visible.map((r) => (
                  <tr key={r.id} tabIndex={0} onClick={() => nav(`/startup/${r.id}`)}
                    onKeyDown={onActivate(() => nav(`/startup/${r.id}`))}>
                    <td>{r.company}</td>
                    <td>{r.pillar}</td>
                    <td>{r.final_score == null ? "—" : Math.round(r.final_score)}</td>
                    <td>{r.hq || "—"}</td>
                    <td>{(r.created_at || "").slice(0, 10)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {control}
        </>
      )}
    </div>
  );
}

export function RecentActivity({ searches }) {
  const rows = searches || [];
  const { visible, control, listId } = useShowMore(rows, { noun: "searches" });
  return (
    <div className="panel">
      <h3>Recent activity ({rows.length})</h3>
      {rows.length === 0 ? (
        <p className="muted" style={{ fontSize: 12 }}>No searches recorded yet.</p>
      ) : (
        <>
          <div style={{ overflowX: "auto" }}>
            <table className="dtable dense" id={listId}>
              <thead>
                <tr><th>When</th><th>Reviewer</th><th>Typed</th><th>Resolved to</th><th>Source</th><th>Took</th></tr>
              </thead>
              <tbody>
                {visible.map((s) => (
                  <tr key={s.id} style={{ cursor: "default" }}>
                    <td>{stamp(s.created_at)}</td>
                    <td>{s.user_upn || s.user_oid}</td>
                    <td>{s.query}</td>
                    <td>{s.company || "—"}</td>
                    <td>
                      <span className="badge">{s.served_from === "cache" ? "database" : "pipeline"}</span>
                    </td>
                    <td>{duration(s.duration_ms)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {control}
        </>
      )}
    </div>
  );
}
