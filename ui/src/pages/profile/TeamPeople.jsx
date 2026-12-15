import React, { useRef, useState } from "react";
import ConfirmedTag from "../../components/ConfirmedTag.jsx";
import { ExtLink } from "../../components/widgets.jsx";

/* The people behind the company, built to hold any number of them. Like the business wheel, it is
   one thing at a time: a strip of names — founders first, then advisors — and the chosen person's
   card beneath at reading size. Ten founders are ten names in a strip that scrolls sideways, not
   ten cards pushing the rest of the section off the screen. One person needs no strip: the card is
   shown on its own. No avatar: the product owner took the figure out.

   A tab set (WAI-ARIA tabs: arrow keys move between people, Home/End jump), because it is one panel
   chosen from a list of names. Every line on a card comes from the research, with its source. */

const NewTag = ({ item }) => (item?.new ? <span className="sig-new">New</span> : null);

function Card({ p }) {
  return (
    <div className="person-card">
      <div className="person-body">
        <span className="person-role">{p.role || (p.kind === "advisor" ? "Advisor" : "Founder")}{p.kind === "advisor" && p.affiliation ? ` · ${p.affiliation}` : ""}</span>
        <p className="person-name">{p.name} <ConfirmedTag item={p} /><NewTag item={p} /></p>
        {p.background && <p className="person-bg">{p.background}</p>}
        <p className="person-links">
          {/* A background read off a page other than the one naming the person links that page. */}
          {p.background && p.background_source && p.background_source !== p.source_url && <ExtLink href={p.background_source}>Source</ExtLink>}{" "}
          {p.linkedin && <ExtLink href={p.linkedin}>LinkedIn</ExtLink>}
        </p>
      </div>
    </div>
  );
}

export default function TeamPeople({ founders = [], advisors = [] }) {
  const people = [...founders.map((f) => ({ ...f, kind: "founder" })), ...advisors.map((a) => ({ ...a, kind: "advisor" }))];
  const [at, setAt] = useState(0);
  const tabs = useRef([]);
  if (!people.length) return null;
  const n = people.length;
  const cur = Math.min(at, n - 1);
  if (n === 1) return <div className="people"><Card p={people[0]} /></div>;

  const choose = (i) => { const next = (i + n) % n; setAt(next); tabs.current[next]?.focus(); };
  const onKeyDown = (e) => {
    const move = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (move) { e.preventDefault(); choose(cur + move); }
    if (e.key === "Home") { e.preventDefault(); choose(0); }
    if (e.key === "End") { e.preventDefault(); choose(n - 1); }
  };
  return (
    <div className="people">
      <div className="people-strip" role="tablist" aria-label={`Team, ${n} people`} onKeyDown={onKeyDown}>
        {people.map((p, i) => (
          <button key={`${p.kind}-${p.name}`} type="button" role="tab" ref={(el) => { tabs.current[i] = el; }}
            id={`person-tab-${i}`} aria-controls="person-panel" aria-selected={i === cur} tabIndex={i === cur ? 0 : -1}
            className={`person-tab${p.kind === "advisor" ? " advisor" : ""}`} onClick={() => setAt(i)} title={p.name}>
            <span className="person-tab-name">{p.name}</span>
            <span className="person-tab-role">{p.kind === "advisor" ? "Advisor" : "Founder"}</span>
          </button>
        ))}
      </div>
      <div id="person-panel" role="tabpanel" aria-labelledby={`person-tab-${cur}`} key={cur}>
        <Card p={people[cur]} />
      </div>
    </div>
  );
}
