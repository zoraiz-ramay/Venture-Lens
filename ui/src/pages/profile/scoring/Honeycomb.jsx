import React from "react";
import { ExtLink } from "../../../components/widgets.jsx";

/* The match as two honeycombs, one panel per side: the startup's terms in one, Siemens' entries
   (tools, Xcelerator industries and topics, or the department's needs) in the other. Each panel has
   its own legend and its own sources, so what a hexagon belongs to is never in doubt.

   The comb is a picture, not a control: flat hexagons, a hairline gap, no shadows, filters or
   motion. An interactive version (a button per hexagon, drop-shadow glow, a detail box) made the
   popup lag — a filter repaints every hexagon on its own. What a hexagon stands for in full, and
   where it came from, is in the panel's "Entries and sources" list beneath it, a native disclosure
   that costs nothing until it is opened; the full name is also the hexagon's tooltip. An entry
   marked `carded` has its own card under the comb (Empower's ranked tools, passed as children),
   which a reviewer needs open rather than behind a disclosure, so the list leaves it out.

   A hexagon is coloured by kind. Where a panel mixes kinds the kind is also written inside it, so
   colour is never the only carrier; where every hexagon is the same kind, the legend says it once.
   Rows alternate three and two hexagons, centred: an odd row centred against an even one sits
   offset by half a hexagon, which is what interlocks them, and a lone item on a two-row gets an
   empty slot beside it so the interlock holds. Three per row fits a 390px phone. */

const KIND = {
  Need: "need", "Use case": "usecase", Technology: "technology", Capability: "capability", Industry: "industry",
  Topic: "topic", "Siemens tool": "tool", "Department need": "dept", "Closest to the startup": "dept",
  "Example need": "dept", "Market signal": "industry",
};
export const KIND_LABEL = { need: "Need", usecase: "Use case", technology: "Technology", capability: "Capability",
  industry: "Industry", topic: "Topic", tool: "Siemens tool", dept: "Department need" };

/** The kind a hexagon is coloured by. A catalog entry's tag is its division for Siemens tools
    ("Digital Industries Software"), so an unknown tag on the Siemens side of Empower is a tool. */
export function kindOf(item, fallback) {
  return KIND[item.tag] || fallback;
}

/** A label that fits four short lines: long department needs keep their first words. */
export function shortLabel(text, max = 44) {
  const s = String(text || "").trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 12 ? cut.lastIndexOf(" ") : cut.length).replace(/[,;:\s]+$/, "")}…`;
}

function rows(items) {
  const out = [];
  for (let i = 0, wide = true; i < items.length; wide = !wide) {
    const n = wide ? 3 : 2;
    const row = items.slice(i, i + n);
    i += n;
    // A lone hexagon on a two-row would sit centred under the middle of a three-row, not between.
    out.push(!wide && row.length === 1 ? [...row, null] : row);
  }
  return out;
}

/* Rows are layout only (role="none"), so a screen reader hears one list of entries, each by its
   kind and full text; the clipped short label is for the eye. */
function Honeycomb({ entries, showKind, label }) {
  return (
    <div className="hexgrid" role="list" aria-label={label}>
      {rows(entries).map((row, r) => (
        <div key={r} className="hexrow" role="none">
          {row.map((e, i) => (!e
            ? <span key={`gap-${i}`} className="hex hex-gap" aria-hidden="true" />
            : <span key={e.item.text} role="listitem" title={e.item.text}
              className={`hex k-${e.kind}${e.item.featured ? " featured" : ""}`}>
              <span className="sr-only">{KIND_LABEL[e.kind]}: {e.item.text}{e.item.featured ? `, ${e.item.featured}` : ""}</span>
              <span className="hex-body" aria-hidden="true">
                {(showKind || e.item.rank) && <span className="hex-kind">
                  {e.item.rank ? `#${e.item.rank}` : ""}{e.item.rank && showKind ? " · " : ""}{showKind ? KIND_LABEL[e.kind] : ""}</span>}
                <span className="hex-label">{shortLabel(e.item.text)}</span>
              </span>
            </span>))}
        </div>
      ))}
    </div>
  );
}

const RELATION_PILL = { complement: "pill-ok", integration: "pill-ok", substitute: "pill-warn" };
const CHECK = { verified: "Confirmed as a Siemens offering", unchecked: "Existence not checked" };
const site = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u; } };

/* Every entry in full with where it came from: the grounding sentence, the catalog's description,
   a tool's rank, relation, reason and existence check, and the source link. */
function Sources({ entries }) {
  return (
    <details className="hex-sources">
      <summary>Entries and sources ({entries.length})</summary>
      <ul>
        {entries.map(({ item, kind }) => (
          <li key={item.text} className={`k-${kind}`}>
            <span className="hex-sources-kind">{KIND_LABEL[kind]}{item.featured ? ` · ${item.featured}` : ""}</span>
            <strong>{item.text}</strong>
            {item.tool && (item.tool.rank || item.tool.relation) && <span className="hex-sources-meta">
              {item.tool.rank && <span>Ranked #{item.tool.rank}</span>}
              {item.tool.relation && <span className={`pill ${RELATION_PILL[item.tool.relation] || "pill-neutral"}`}>{item.tool.relation}</span>}
              {item.tool.division && <span className="muted">{item.tool.division}</span>}</span>}
            {item.tool?.reason && <span>{item.tool.reason}</span>}
            {item.detail && <span className="muted">{item.detail}</span>}
            {item.quote && <q className="hex-sources-quote">{item.quote}</q>}
            {(item.tool || item.verified) && <span className={item.verified || item.tool?.check === "verified" ? "tool-card-check ok" : "tool-card-check"}>
              {item.verified ? CHECK.verified : CHECK[item.tool?.check] || CHECK.unchecked}</span>}
            {item.url && <span className="hex-sources-link">Source: <ExtLink href={item.url}>{site(item.url)}</ExtLink></span>}
          </li>
        ))}
      </ul>
    </details>
  );
}

/* One side of the match: its heading, legend, comb and sources. */
export function MatchPanel({ side, eyebrow, node, items, fallbackKind, note, children }) {
  const entries = items.map((item) => ({ item, kind: kindOf(item, fallbackKind) }));
  const kinds = [...new Set(entries.map((e) => e.kind))];
  const listed = entries.filter((e) => !e.item.carded);
  return (
    <div className={`match-panel ${side}`}>
      <div className="match-panel-head">
        <span className="eyebrow">{eyebrow}</span>
        <h5 className="pv-side-title">{node.label}</h5>
        <p className="opp-hint">{node.hint}</p>
        {kinds.length > 0 && <ul className="hex-legend" aria-label={`${eyebrow} colours`}>
          {kinds.map((k) => <li key={k} className={`k-${k}`}><span className="hex-swatch" aria-hidden="true" />{KIND_LABEL[k]}</li>)}
        </ul>}
        {note}
      </div>
      {entries.length > 0 ? <>
        <Honeycomb entries={entries} showKind={kinds.length > 1} label={`${eyebrow}: ${node.label}`} />
        {children}
        {listed.length > 0 && <Sources entries={listed} />}
      </> : <p className="opp-empty">{node.empty}</p>}
    </div>
  );
}
