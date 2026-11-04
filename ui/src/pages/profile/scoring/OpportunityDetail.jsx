import React from "react";
import { iconArrowRight } from "@siemens/ix-icons/icons";
import Icon from "../../../components/Icon.jsx";
import { ExtLink } from "../../../components/widgets.jsx";
import { MatchPanel } from "./Honeycomb.jsx";
import PillarMethod from "./PillarMethod.jsx";
import SiemensRelationship from "./SiemensRelationship.jsx";
import { opportunity, readableStatement, signals, splitLead } from "./presentation.js";

const RELATION_PILL = { complement: "pill-ok", integration: "pill-ok", substitute: "pill-warn" };
const BAND_PILL = { strong: "pill-ok", review: "pill-warn", no_match: "pill-neutral" };
const VERDICT_PILL = { makes_sense: "pill-ok", worth_exploring: "pill-warn", not_yet: "pill-neutral" };
const SIDE = { Empower: ["The startup", "Siemens"], Connect: ["The startup", "Siemens Xcelerator"], Collaborate: ["The startup", "The department"] };
const site = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u; } };

/* The pillar's 0–9 total as nine slots in the engine's band, beside the band in words — the
   number and the band together, so neither has to be decoded alone. */
function ScoreBadge({ name, pillar, row }) {
  return (
    <span className="pv-score" role="img" aria-label={`${name} ${pillar.total} of 9, ${row.bandLabel}`}>
      <span className="pv-score-num"><strong>{pillar.total}</strong>/9</span>
      <span className="pv-score-slots" aria-hidden="true">
        {Array.from({ length: 9 }, (_, i) => <span key={i} className={i < pillar.total ? "on" : ""} />)}
      </span>
      <span className={`pill ${BAND_PILL[pillar.band] || "pill-neutral"}`}>{row.bandLabel}</span>
    </span>
  );
}

/* What the pillar concludes, before anything that explains it: the validated statement (its first
   sentence large, the rest as body), Connect's partnership verdict, or the plain fact that no
   supported link was found. Catalog ids in the model's prose are dropped (readableStatement). */
function Verdict({ outcome, pillar }) {
  const [lead, rest] = splitLead(readableStatement(outcome.statement, pillar));
  const c = outcome.case;
  return (
    <div className="pv-verdict">
      {c && <p className="pv-verdict-case"><span className={`pill ${VERDICT_PILL[c.verdict] || "pill-neutral"}`}>{c.title}</span>
        <span>{c.summary}</span></p>}
      {lead && <p className="pv-verdict-lead">{lead}</p>}
      {rest && <p className="pv-verdict-rest">{rest}</p>}
      {!lead && !c && <p className="opp-empty">{outcome.empty}</p>}
    </div>
  );
}

/* Why the score is what it is: each criterion with its level in words and the first sentence of
   the reasoning, and a way into its full detail. The exact n/3 scores stay in Scoring method;
   here a three-slot meter carries the level, and its accessible name the number. */
function CriterionRows({ pillar, name, onOpen, verdict }) {
  const weak = Object.fromEntries(signals(pillar, name).map((s) => [s.id, s.weak]));
  return (
    <section className="pv-section" aria-labelledby={`pv-why-${name}`}>
      <h4 id={`pv-why-${name}`} className="pv-section-title">Why this score</h4>
      <ul className="pv-criteria">
        {pillar.criteria.map((c) => {
          const [reason] = splitLead(readableStatement(c.rationale, pillar));
          return (
            <li key={c.id} className={`pv-crit${c.counted === false ? " uncounted" : ""}`}>
              <span className="pv-crit-label">{c.label}</span>
              <span className="strength-meter three" role="img" aria-label={`${c.score} of 3`}>
                {[1, 2, 3].map((i) => <span key={i} className={i <= c.score ? "on" : ""} />)}
              </span>
              <span className="pv-crit-level">{c.anchor}
                {weak[c.id] && <span className="pv-crit-flag">Next step needs definition</span>}
                {c.counted === false && <span className="muted"> · not counted</span>}</span>
              {/* Actionability's reasoning is often the statement itself, already the verdict above. */}
              {reason && reason !== verdict && <p className="pv-crit-reason">{reason}</p>}
              <button type="button" className="link-btn pv-crit-open" onClick={() => onOpen(c.id)}
                aria-label={`Evidence and scale for ${c.label}`}>Evidence</button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/* Empower's ranked tool list: up to five Siemens tools the startup relates to, strongest first,
   each with its relation, the reason, and whether a web search confirmed the product exists. The
   match shows them as hexagons, and these cards sit under them in the Siemens panel in both views
   (`heading={false}`, the panel names them): the tools are what Empower recommends, so what each is
   to the startup is not behind a disclosure. They cannot move the score. Which tools the model could choose from came from semantic + word search
   (core/tool_search.py); a run that fell back to word matching says so. */
const CHECK = { verified: "Confirmed as a Siemens offering", unchecked: "Existence not checked" };

export function RecommendedTools({ pillar, note = true, heading = true }) {
  const tools = pillar?.recommended_tools || [];
  const wordsOnly = pillar?.retrieval?.method === "words";
  if (!tools.length && !wordsOnly) return null;
  const Wrap = heading ? "section" : React.Fragment;
  return (
    <Wrap {...(heading ? { className: "opp-other", "aria-labelledby": "recommended-tools" } : {})}>
      {heading && <h4 id="recommended-tools">Recommended Siemens tools{tools.length ? ` (${tools.length})` : ""}</h4>}
      {wordsOnly && note && <p className="muted" role="note">Tools were shortlisted by word matching only
        {pillar.retrieval.reason ? ` (${pillar.retrieval.reason})` : ""}, so a relevant tool described in other words may be missing.</p>}
      {tools.length > 0 && <ol className="tool-cards ranked" aria-label="Recommended Siemens tools, strongest first">{tools.map((t) => (
        <li key={t.id} className="tool-card">
          <span className="tool-card-head"><span className="tool-rank" aria-hidden="true">{t.rank}</span><strong>{t.name}</strong>
            <span className={`pill ${RELATION_PILL[t.relation] || "pill-neutral"}`}>{t.relation}</span></span>
          {t.division && <span className="tool-card-division">{t.division}</span>}
          <p>{t.reason}</p>
          <small className={t.check === "verified" ? "tool-card-check ok" : "tool-card-check"}>{CHECK[t.check] || CHECK.unchecked}
            {t.url && <> · <ExtLink href={t.url}>siemens.com</ExtLink></>}</small>
        </li>))}</ol>}
    </Wrap>
  );
}

/* The match: what the startup brings beside what Siemens brings, each as a honeycomb
   (Honeycomb.jsx), joined by an arrow when the assessment supported a link and a dashed line with
   no head when it did not — the shape says which, not only the words under it. Empower's ranked
   tools are its Siemens side, so a tool the criteria cited is one hexagon, not two; its card under
   the comb carries its relation, reason and check, so the panel's sources list skips it. */
function siemensItems(name, siemens, pillar) {
  const items = siemens.items || [];
  if (name === "Collaborate") return items.map((t) => (t.tag === "Closest to the startup" ? { ...t, featured: "closest to the startup" } : t));
  if (name !== "Empower") return items;
  const ranked = (pillar.recommended_tools || []).map((t) => ({ text: t.name, tag: "Siemens tool", rank: t.rank, tool: t, url: t.url || "",
    verified: t.check === "verified", featured: t.rank === 1 ? "strongest match" : "", carded: true }));
  const names = new Set(ranked.map((t) => t.text));
  return [...ranked, ...items.filter((t) => !names.has(t.text)).map((t) => ({ ...t, tool: { division: t.tag } }))];
}

function Match({ name, opp, pillar }) {
  const [startup, siemens] = opp.nodes;
  const wordsOnly = name === "Empower" && pillar.retrieval?.method === "words";
  return (
    <section className="pv-section" aria-labelledby={`pv-match-${name}`}>
      <h4 id={`pv-match-${name}`} className="pv-section-title">The match</h4>
      <div className="pv-match">
        <MatchPanel side="startup" eyebrow={SIDE[name][0]} node={startup} items={startup.items || []} fallbackKind="usecase" />
        <span className="pv-link" aria-hidden="true">
          <svg width="40" height="14" viewBox="0 0 40 14">
            <path d={opp.gap ? "M2 7h36" : "M2 7h32M28 2l6 5-6 5"} fill="none" stroke="currentColor" strokeWidth="1.6"
              strokeDasharray={opp.gap ? "3 4" : undefined} strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <small>{opp.connector}</small>
        </span>
        <MatchPanel side="siemens" eyebrow={SIDE[name][1]} node={siemens} items={siemensItems(name, siemens, pillar)}
          fallbackKind={name === "Collaborate" ? "dept" : "tool"}
          note={wordsOnly && <p className="muted" role="note">Tools were shortlisted by word matching only
            {pillar.retrieval.reason ? ` (${pillar.retrieval.reason})` : ""}, so a relevant tool described in other words may be missing.</p>}>
          {name === "Empower" && <RecommendedTools pillar={pillar} note={false} heading={false} />}
        </MatchPanel>
      </div>
    </section>
  );
}

/* Connect's case for partnering, point by point, each for or against with its source — built by
   core/pillars.connect_case from the criteria, never a model's opinion — then the sellers that
   already sell this and the market signals the score counted. */
function ConnectCase({ outcome }) {
  const c = outcome.case;
  const items = outcome.items || [];
  const sellers = items.filter((i) => i.tag !== "Market signal");
  const market = items.filter((i) => i.tag === "Market signal");
  if (!c && !items.length) return null;
  return (
    <section className="pv-section" aria-labelledby="pv-case">
      <h4 id="pv-case" className="pv-section-title">Partnership case</h4>
      {c?.points?.length > 0 && <ul className="connect-case-points" aria-label="Why">
        {c.points.map((pt) => (
          <li key={pt.text} className={`connect-case-point ${pt.tone}`}>
            <span className="connect-case-tone" aria-hidden="true">{pt.tone === "plus" ? "For" : "Against"}</span>
            <span><span className="sr-only">{pt.tone === "plus" ? "In favour: " : "Against: "}</span>{readableStatement(pt.text)}
              {pt.sources.map((u) => <span key={u}> <ExtLink href={u}>{site(u)}</ExtLink></span>)}</span>
          </li>
        ))}
      </ul>}
      {(sellers.length > 0 || market.length > 0) && <div className="pv-case-facts">
        {sellers.length > 0 && <div><span className="eyebrow">Already sold in Xcelerator by</span>
          <ul className="pv-chips">{sellers.map((s) => <li key={s.text} className={s.tag ? "pv-chip" : "pv-chip more"}>
            {s.url ? <ExtLink href={s.url}>{s.text}</ExtLink> : s.text}</li>)}</ul></div>}
        {market.length > 0 && <div><span className="eyebrow">Market signals counted</span>
          <ul className="pv-chips">{market.map((s) => <li key={s.text} className="pv-chip">
            {s.url ? <ExtLink href={s.url}>{s.text}</ExtLink> : s.text}</li>)}</ul></div>}
      </div>}
    </section>
  );
}

/* Empower keeps what used to be a separate portfolio section: the other Siemens tools the
   startup relates to, with their relation. Their old match confidence is a different, older
   measure than the pillar rubric, so it is labelled as such. */
function OtherTools({ res }) {
  const matches = res.fit?.matches || [];
  const stance = res.routing?.portfolio_stance;
  if (!matches.length && !stance?.label) return null;
  return (
    <section className="opp-other" aria-labelledby="other-tools">
      <h4 id="other-tools">Other Siemens tools</h4>
      {stance?.label && <p><span className={`verdict ${stance.competes ? "blocked" : "eligible"}`}>{stance.label}</span> <span className="muted">{stance.note}</span></p>}
      <ul className="tool-cards">{matches.map((m, i) => (
        <li key={`${m.tool}-${i}`} className="tool-card">
          <span className="tool-card-head"><strong>{m.tool}</strong>
            {m.relation && <span className={`pill ${RELATION_PILL[m.relation] || "pill-neutral"}`}>{m.relation}</span>}</span>
          {m.division && <span className="tool-card-division">{m.division}</span>}
          {m.rationale && <p>{m.rationale}</p>}
          {typeof m.confidence === "number" && <small className="muted">Earlier portfolio-match confidence {m.confidence}/100 · not part of the pillar rubric</small>}
        </li>))}</ul>
    </section>
  );
}

/* One route, read top to bottom: what it concludes and how strongly, why each criterion scored as
   it did, what the startup and Siemens each bring, and — for Connect — the case point by point.
   It used to be three equal-height "Step" cards joined by arrows: the conclusion sat in the last
   column, the columns stretched to the tallest, and below ~1000px they collapsed to strips. */
export default function OpportunityDetail({ res, name, row, detailed = false, onOpenCriterion }) {
  const pillar = res.assessment?.pillars?.[name];
  if (!row || row.state === "pending") return <div className="opp-skeleton" role="status" aria-label={`${name} is being assessed`}><span /><span /><span /></div>;
  if (row.state === "legacy") return <p className="muted" role="status">Legacy run: routes are assessed for a department. Assess this run for a department above.</p>;
  if (row.state === "unassessed") {
    return <div role="status"><p><span className="verdict unassessed">Not assessed</span> <span className="muted">{row.message || `${name} was not assessed on this run.`}</span></p>
      <p className="muted">Refresh the evaluation from the page header to try again.</p>
      {name === "Empower" && <OtherTools res={res} />}</div>;
  }
  const opp = opportunity(res, name);
  const outcome = opp.nodes[2];
  // The recommended route's next step is already the hero's; repeating it here adds nothing.
  const next = opp.nextStep && name !== res.routing?.pillar ? readableStatement(opp.nextStep, pillar) : "";
  return (
    <div className={`opp pv${opp.gap ? " gap" : ""}`}>
      <div className="pv-head">
        <div><h3>{opp.title}</h3><p className="muted">{opp.note}</p></div>
        <ScoreBadge name={name} pillar={pillar} row={row} />
      </div>
      {/* Keyed by route, so a list opened on one route is not still open on the next. */}
      <div key={name} className="pv-body" role="group" aria-label={`${name} opportunity map`}>
        <Verdict outcome={outcome} pillar={pillar} />
        {next && <div className="next-step-box"><Icon icon={iconArrowRight} size={20} />
          <div><span className="eyebrow">{opp.gap ? "Review action" : "Next step"}</span>{next}</div></div>}
        <CriterionRows pillar={pillar} name={name} onOpen={onOpenCriterion}
          verdict={splitLead(readableStatement(outcome.statement, pillar))[0]} />
        <Match name={name} opp={opp} pillar={pillar} />
        {name === "Connect" && <ConnectCase outcome={outcome} />}
      </div>
      {name === "Collaborate" && <SiemensRelationship res={res} pillar={pillar} />}
      {detailed && <>
        <PillarMethod pillar={pillar} row={row} name={name} onOpenCriterion={onOpenCriterion} />
        {name === "Empower" && <OtherTools res={res} />}
      </>}
    </div>
  );
}
