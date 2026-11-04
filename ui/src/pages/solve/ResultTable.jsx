import React, { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { IxButton } from "@siemens/ix-react";
import { iconChevronDownSmall, iconChevronUpSmall, iconOpenExternal, iconSort } from "@siemens/ix-icons/icons";
import Icon from "../../components/Icon.jsx";
import { ExtLink, Loading, toHref } from "../../components/widgets.jsx";
import { FACT_SOURCES, LEVEL_ORDER, LEVEL_TONE, LEVELS, MEMBERSHIP, RECORD_SOURCES, RELATIONSHIPS, evaluateHref } from "./labels.js";
import { factValue, yearOf } from "./answerData.js";

/* The startups behind the number, as a real table: sortable columns, a sticky header, and below
   900px each row becomes a card (the same cells, labelled). Every value says where it came from;
   the quote is the startup's own sentence that put it in the count; a relationship is a tag
   coloured by how well it is evidenced, with a link to its source when there is one. GlassDollar is
   asked about a row only on Details — it is rate limited. */

const DETAIL_STATUS = {
  not_found: "GlassDollar has no profile for it.",
  rate_limited: "GlassDollar's limit was reached. Try again in a minute.",
  unavailable: "GlassDollar could not be reached.",
};
const rank = (r) => Math.min(...(r.relationships || []).map((x) => {
  const i = LEVEL_ORDER.indexOf(x.level);
  return i < 0 ? 9 : i;
}), 9);
const SORTS = {
  name: (r) => r.name.toLowerCase(),
  relationships: (r) => rank(r) * 100 - (r.relationships || []).length,
  hq: (r) => factValue(r, "hq").toLowerCase() || "~",
  founded: (r) => yearOf(r) ?? 9999,
  stage: (r) => factValue(r, "stage").toLowerCase() || "~",
};
// A table cell has room for a word, not a sentence: where each fact came from, said briefly. A
// pitch-form answer stays marked as the startup's own claim.
const CELL_SOURCES = { application: "Self-reported", glassdollar_profile: "GlassDollar", glassdollar_api: "GlassDollar",
  evaluation: "Our evaluation", tracxn: "Tracxn", xcelerator: "Siemens Xcelerator" };
const SORT_NAMES = { name: "Startup", relationships: "Siemens relationship", hq: "HQ", founded: "Founded", stage: "Stage" };
const sourceOf = (r) => (r.sources || [r.source]).filter(Boolean).map((s) => RECORD_SOURCES[s] || s).join(", ");

function SortHeader({ id, label, sort, setSort }) {
  const on = sort.key === id;
  return (
    <th scope="col" aria-sort={on ? (sort.dir > 0 ? "ascending" : "descending") : "none"}>
      <button type="button" className="viz-sort" onClick={() => setSort({ key: id, dir: on ? -sort.dir : 1 })}>
        {label}<Icon icon={on ? (sort.dir > 0 ? iconChevronUpSmall : iconChevronDownSmall) : iconSort} size={12} />
      </button>
    </th>
  );
}

function Fact({ r, k }) {
  const v = factValue(r, k);
  if (!v) return <span className="solve-cell-empty">—</span>;
  const src = r.facts[k].source;
  return <>{v}<small className="viz-src" title={FACT_SOURCES[src] || undefined}>{CELL_SOURCES[src] || FACT_SOURCES[src] || src || "source not stated"}</small></>;
}

function Quote({ r }) {
  const [open, setOpen] = useState(false);
  const text = r.quote || r.description || "";
  if (!text) return <span className="solve-cell-empty">—</span>;
  const long = text.length > 140;
  return (
    <>
      <q className={`viz-quote${open ? " open" : ""}`}>{text}</q>
      {!r.quote && <small className="viz-src">Its description</small>}
      {long && <button type="button" className="viz-more" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "Less" : "More"}<span className="sr-only"> of {r.name}'s quote</span></button>}
    </>
  );
}

export function RelTags({ items }) {
  if (!items?.length) return <span className="solve-cell-empty">—</span>;
  const sorted = [...items].sort((a, b) => LEVEL_ORDER.indexOf(a.level) - LEVEL_ORDER.indexOf(b.level));
  return (
    <ul className="viz-rels">
      {sorted.map((x, i) => {
        const label = x.label || RELATIONSHIPS[x.kind] || x.kind;
        const href = toHref(x.url);
        return (
          <li key={`${x.kind}-${i}`} className="viz-rel" title={x.detail || undefined}>
            <span className="viz-key" style={{ background: LEVEL_TONE[x.level] || LEVEL_TONE.self_reported }} />
            <span>{label}</span><span className="viz-rel-level">{LEVELS[x.level] || x.level}</span>
            {href && <a href={href} target="_blank" rel="noopener noreferrer" aria-label={`Source: ${label}`}>
              <Icon icon={iconOpenExternal} size={12} /></a>}
          </li>
        );
      })}
    </ul>
  );
}

function DetailState({ d }) {
  if (!d) return null;
  if (d.loading) return <Loading text="Asking GlassDollar…" />;
  if (d.error) return <p className="viz-detail-msg" role="alert">GlassDollar lookup failed: {d.error}</p>;
  if (DETAIL_STATUS[d.status]) return <p className="muted viz-detail-msg" role="status">{DETAIL_STATUS[d.status]}</p>;
  const n = Object.keys(d.facts || {}).length;
  return <p className="muted viz-detail-msg" role="status">
    {n ? `Updated from GlassDollar (${n} ${n === 1 ? "fact" : "facts"}).` : "GlassDollar had nothing to add."}</p>;
}

export default function ResultTable({ rows, label, quoteHeader = "Why it counts", selected, onToggle, details, onDetails }) {
  const [sort, setSort] = useState({ key: null, dir: 1 });
  const sorted = useMemo(() => {
    if (!sort.key) return rows;
    const f = SORTS[sort.key];
    return [...rows].sort((a, b) => { const x = f(a); const y = f(b); return (x < y ? -1 : x > y ? 1 : 0) * sort.dir; });
  }, [rows, sort]);
  return (
    <div className="viz-table-wrap">
      {/* Below 900px the header row is hidden (each row is a card), so sorting moves here. */}
      <label className="viz-sort-mobile">Sort by
        <select className="input" aria-label={`Sort ${label} by`} value={sort.key || ""} onChange={(e) => setSort({ key: e.target.value || null, dir: 1 })}>
          <option value="">As counted</option>
          {Object.entries(SORT_NAMES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </label>
      <table className="viz-table" aria-label={label}>
        <thead>
          <tr>
            <th scope="col" className="viz-col-pick"><span className="sr-only">Select</span></th>
            <SortHeader id="name" label="Startup" sort={sort} setSort={setSort} />
            <th scope="col" className="viz-col-quote">{quoteHeader}</th>
            <SortHeader id="relationships" label="Siemens relationship" sort={sort} setSort={setSort} />
            <SortHeader id="hq" label="HQ" sort={sort} setSort={setSort} />
            <SortHeader id="founded" label="Founded" sort={sort} setSort={setSort} />
            <SortHeader id="stage" label="Stage" sort={sort} setSort={setSort} />
            <th scope="col">Source</th>
            <th scope="col"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((r) => {
            const d = details[r.id];
            const member = MEMBERSHIP[r.membership];
            return (
              <tr key={r.id} className={selected.includes(r.id) ? "picked" : undefined}>
                <td className="viz-col-pick">
                  <input type="checkbox" className="solve-pick" checked={selected.includes(r.id)}
                    onChange={() => onToggle(r.id)} aria-label={`Select ${r.name}`} />
                </td>
                <th scope="row" className="viz-cell-name">
                  <Link to={evaluateHref(r)}>{r.name}</Link>
                  {member && <span className={`viz-member ${r.membership}`} title={member.hint}>{member.label}</span>}
                  {r.run_id && <span className="viz-member">Evaluated</span>}
                </th>
                <td data-label={quoteHeader} className="viz-col-quote"><Quote r={r} /></td>
                {/* A cell with nothing in it is left out of the phone's card rather than labelled "—". */}
                <td data-label="Siemens relationship" className={r.relationships?.length ? undefined : "viz-empty"}>
                  <RelTags items={r.relationships} /></td>
                {["hq", "founded", "stage"].map((k) => (
                  <td key={k} data-label={SORT_NAMES[k]} className={factValue(r, k) ? undefined : "viz-empty"}><Fact r={r} k={k} /></td>
                ))}
                <td data-label="Source">{sourceOf(r) || "—"}</td>
                <td className="viz-cell-actions">
                  <IxButton variant="tertiary" disabled={d?.loading || d?.status === "used"} onClick={() => onDetails(r.id)}>
                    Details<span className="sr-only"> for {r.name}</span></IxButton>
                  {r.website && <ExtLink href={r.website}>Website<span className="sr-only"> of {r.name}</span></ExtLink>}
                  <DetailState d={d} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
