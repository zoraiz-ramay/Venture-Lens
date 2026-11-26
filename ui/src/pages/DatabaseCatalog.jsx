import React, { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { IxContentHeader } from "@siemens/ix-react";
import { iconSearch } from "@siemens/ix-icons/icons";
import { api } from "../api.js";
import ErrorBox from "../components/ErrorBox.jsx";
import Icon from "../components/Icon.jsx";
import DatabaseTabs from "./DatabaseTabs.jsx";

/* One reference database (`?db=`), searched by words on the server and read as cards. Explore
 * keys it by database, so switching tabs starts a fresh search box rather than carrying the last.
 *
 * The query lives in `?q=` so a search can be shared, and is sent a moment after typing stops, not
 * per keystroke. Each row shows only what its catalog entry holds, one column per field as the
 * server lists them; the source file is named once, above the table. */
const WAIT_MS = 250;

/* A cell's text, clamped to two lines with the whole of it on hover: an application's business
   model runs to a paragraph, and one long answer should not make its row ten lines tall. */
function Cell({ text, hover = text }) {
  return text ? <span className="db-cell" title={hover}>{text}</span> : <span className="muted">—</span>;
}

function Row({ e, columns, action }) {
  const nav = useNavigate();
  return (
    <tr>
      <th scope="row" className="sticky-col">
        <span className="db-name">{e.url ? <a href={e.url} target="_blank" rel="noopener noreferrer">{e.title}</a> : e.title}</span>
      </th>
      <td className="db-desc"><Cell text={e.text} hover={e.more || e.text} /></td>
      {columns.map((c) => <td key={c.key}><Cell text={e.cells[c.key]} /></td>)}
      {action && (
        <td>{e.evaluate && (
          <button className="tool-btn" aria-label={`Evaluate ${e.title}`}
            onClick={() => nav(`/startup/new?name=${encodeURIComponent(e.evaluate)}`)}>Evaluate</button>)}</td>)}
    </tr>
  );
}

/* The column heading names where the column's values come from when the catalog mixes sources, so
   a reviewer reads "Funding · GlassDollar profile" once instead of beside every value. */
function Table({ label, columns, entries, action }) {
  return (
    <div className="grid-shell db-shell">
      <table className="dtable db-table" aria-label={`${label} results`}>
        <thead>
          <tr>
            <th scope="col" className="sticky-col">Name</th>
            <th scope="col">Description</th>
            {columns.map((c) => (
              <th scope="col" key={c.key}>{c.label}{c.source && <span className="db-col-src">{c.source}</span>}</th>))}
            {action && <th scope="col"><span className="sr-only">Actions</span></th>}
          </tr>
        </thead>
        <tbody>
          {entries.map((e) => <Row key={e.id} e={e} columns={columns} action={action} />)}
        </tbody>
      </table>
    </div>
  );
}

export default function DatabaseCatalog({ id }) {
  const [params, setParams] = useSearchParams();
  const q = params.get("q") || "";
  const [text, setText] = useState(q);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [loadingMore, setLoadingMore] = useState(false);
  // The search a response answers; a page for an older one is dropped rather than appended.
  const asked = useRef("");

  useEffect(() => {
    if (text === q) return undefined;
    const t = setTimeout(() => setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (text.trim()) next.set("q", text); else next.delete("q");
      return next;
    }, { replace: true }), WAIT_MS);
    return () => clearTimeout(t);
  }, [text, q, setParams]);

  useEffect(() => {
    const key = `${id}|${q}`;
    asked.current = key;
    setData(null); setError("");
    api.database(id, q).then((d) => asked.current === key && setData(d))
      .catch((e) => asked.current === key && setError(e.message));
  }, [id, q]);

  const more = () => {
    const key = asked.current;
    setLoadingMore(true);
    api.database(id, q, data.entries.length)
      .then((d) => asked.current === key && setData((prev) => ({ ...prev, entries: [...prev.entries, ...d.entries] })))
      .catch((e) => asked.current === key && setError(e.message))
      .finally(() => setLoadingMore(false));
  };

  const label = data?.label || "Database";
  return (
    <div>
      <div className="crumb">Workspace &gt; Database</div>
      <IxContentHeader textOverflow="ellipsis" headerTitle="Database" headerSubtitle={data ? `${label} · ${data.total.toLocaleString()} results` : "Loading…"} />
      <DatabaseTabs current={id} />
      {data?.description && (
        <p className="db-about">{data.description}{data.source && <> Read from <code>{data.source}</code>.</>}</p>)}
      <label className="db-search">
        <Icon icon={iconSearch} size={16} />
        <input type="search" value={text} onChange={(e) => setText(e.target.value)}
          placeholder={`Search ${label.toLowerCase()}…`} aria-label={`Search ${label}`} />
      </label>
      {error && <ErrorBox message={error} hint="is the API running?" />}
      {!data && !error && (
        <div aria-busy="true">{Array.from({ length: 6 }).map((_, i) => <div key={i} className="skel skel-row" />)}</div>)}
      {data && !data.available && (
        <div className="empty"><h4>{label} is not available here</h4><p>{data.reason || "The file could not be read."}</p></div>)}
      {data?.available && data.total === 0 && (
        <div className="empty"><h4>Nothing matches</h4>
          <p>{q ? `No entry holds every word of "${q}". Try fewer words.` : "This database has no entries."}</p></div>)}
      {data?.available && data.total > 0 && <>
        <Table label={label} columns={data.columns || []} entries={data.entries} action={data.entries.some((e) => e.evaluate)} />
        {data.entries.length < data.total && (
          <div className="db-more">
            <span className="muted">Showing {data.entries.length.toLocaleString()} of {data.total.toLocaleString()}</span>
            <button className="tool-btn" onClick={more} disabled={loadingMore}>{loadingMore ? "Loading…" : "Show more"}</button>
          </div>)}
      </>}
    </div>
  );
}
