import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api.js";

/* Every database the app reads, one link each, above whichever one is open.
 *
 * Links rather than tabs: each is its own URL (`/explore?db=tools`), so a reviewer can share the
 * search they are looking at, and the companies grid keeps `/explore` exactly as saved views and
 * bookmarks expect. The live services are named under them because they are databases the
 * evaluation reads too, but nothing from them is stored here to browse. */
export default function DatabaseTabs({ current = "" }) {
  const [list, setList] = useState(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let live = true;
    api.databases().then((d) => live && setList(d)).catch(() => live && setError(true));
    return () => { live = false; };
  }, []);
  const tabs = [{ id: "", label: "Evaluated startups" }, ...(list?.databases || [])];
  return (
    <div className="db-nav">
      <nav aria-label="Databases">
        <ul className="db-tabs">
          {tabs.map((t) => (
            <li key={t.id}>
              <Link to={t.id ? `/explore?db=${t.id}` : "/explore"} aria-current={t.id === current ? "page" : undefined}
                className={t.id === current ? "on" : ""}>
                {t.label}{typeof t.count === "number" && <span className="db-count">{t.count.toLocaleString()}</span>}
              </Link>
            </li>))}
          {!list && !error && <li className="db-tabs-loading" aria-live="polite">Loading the other databases…</li>}
        </ul>
      </nav>
      {error && <p className="db-live">The other databases could not be listed. Reload to try again.</p>}
      {list?.live?.length > 0 && (
        <p className="db-live">
          Also searched live during an evaluation:{" "}
          {list.live.map((s, i) => (
            <React.Fragment key={s.id}>{i > 0 && " · "}
              <span title={s.description}><strong>{s.label}</strong>{s.available ? "" : " (not configured here)"}</span>
            </React.Fragment>))}
        </p>)}
    </div>
  );
}
