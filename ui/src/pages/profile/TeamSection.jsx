import React, { useEffect, useRef, useState } from "react";
import { iconCoins, iconCustomer, iconHandshake, iconTrophy, iconUndo } from "@siemens/ix-icons/icons";
import ConfirmedTag from "../../components/ConfirmedTag.jsx";
import ErrorBox from "../../components/ErrorBox.jsx";
import Icon from "../../components/Icon.jsx";
import InvestorMap from "./InvestorMap.jsx";
import Section from "./Section.jsx";
import TeamPeople from "./TeamPeople.jsx";
import { TAG, withEdits } from "./TeamEdits.jsx";
import { useMyTeam } from "../../components/zorro/Zorro.jsx";
import { namedCustomers } from "./ecosystem.js";
import { dedupePeople, withoutListed } from "./people.js";
import { useLookup } from "./scoring/TractionLookup.jsx";

/* Team & ecosystem: the founders and the external validation behind them — investors, programmes,
   partners and reference customers. They are searched once: a full refresh of the evaluation reuses what any earlier run
   found (core/profile.research_profile(known_team)); a full refresh of the profile searches again. What it finds is stored and merged in after the run's own
   entries, so the evaluation's citations keep pointing at the same people, and it is carried into
   the next full evaluation. Until the stored record arrives the run's own lists are shown.

   Laid out in two: on the left the people and four columns of names (investors, programmes,
   partners, customers — each scrolling on its own when it is long); on the right the Team agent's
   map of the sector's major investors. A name is just a name: nothing opens from it. Each used to
   open a detail researched by its own agent (lookups "relations" for programmes and partners,
   "customers" for customers), and those agents ran on every profile, for names a reviewer mostly
   never opened; the product owner dropped the details to save those model calls. */

/* Each column is a card that flips: its front is the column's full name ("Programmes and awards"),
   its back the names themselves. The product owner wanted the four boxes to read as four labelled
   cards first, opened one at a time. Both faces share one grid cell, so the card is as tall as its
   longer face and the row of four stays level; the face turned away is aria-hidden and inert, and
   CSS hides it half-way through the turn, when it is edge-on. */
function Column({ icon, label, items, kind, onUndo }) {
  const [flipped, setFlipped] = useState(false);
  // Turned back at least once: only then does the closing turn play, not on first render.
  const [turned, setTurned] = useState(false);
  const back = useRef(null);
  const front = useRef(null);
  if (!items.length) return null;
  const turn = (to) => {
    setFlipped(to);
    setTurned(true);
    // Focus follows the card: onto the back's first name, or back onto the front.
    requestAnimationFrame(() => (to ? back.current?.querySelector(".flip-close") : front.current)?.focus());
  };
  return (
    <section className={`team-col flip k-${kind}${flipped ? " flipped" : turned ? " unflipped" : ""}`} aria-label={label}>
      <div className="flip-inner">
        <div className="flip-face flip-front" aria-hidden={flipped || undefined} inert={flipped || undefined}>
          <button ref={front} type="button" className="flip-open" aria-expanded={flipped} aria-label={`Show ${label}`}
            onClick={() => turn(true)}>
            {/* The card's picture: its own icon, large and faint, behind the name. */}
            <span className="flip-mark" aria-hidden="true"><Icon icon={icon} size={96} /></span>
            <span className="team-col-icon" aria-hidden="true"><Icon icon={icon} size={18} /></span>
            <span className="flip-label">{label}</span>
            <span className="flip-hint" aria-hidden="true">Open</span>
          </button>
        </div>
        <div ref={back} className="flip-face flip-back" aria-hidden={!flipped || undefined} inert={!flipped || undefined}>
          <h4 className="team-col-head"><span className="team-col-icon" aria-hidden="true"><Icon icon={icon} size={14} /></span>
            <span className="team-col-label" title={label}>{label}</span>
            <button type="button" className="flip-close" aria-label={`Hide ${label}`} title="Turn back"
              onClick={() => turn(false)}><Icon icon={iconUndo} size={14} /></button></h4>
          <ul className="team-col-list">
            {items.map((x) => {
              const claimed = kind === "programme" && String(x.confidence || "").toLowerCase() === "self_asserted";
              // The reviewer's own change (Zorro) keeps its tag; its note is the name's tooltip and its
              // undo sits beside it, now that there is no detail to hold them.
              const note = x.mine?.note ? `${TAG[x.mine.op]}: ${x.mine.note}` : undefined;
              return (
                <li key={x.name}>
                  <span className={`team-name${x.mine?.op === "remove" ? " removed" : ""}`} title={note}>
                    {x.name}{claimed && <span className="muted"> · claimed</span>}
                    {x.mine && <span className="answer-label team-mine">{TAG[x.mine.op]}</span>}
                  </span>
                  {x.mine && onUndo && (
                    <button type="button" className="mine-undo" aria-label={`Undo your change to ${x.name}`} title="Undo"
                      onClick={() => onUndo(x.mine)}><Icon icon={iconUndo} size={14} /></button>
                  )}
                  {/* No "New" on any card's names: the product owner found it noise. */}
                  <ConfirmedTag item={x} />
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </section>
  );
}

/* The lists the team search looks for, as the page names them. A list it has not answered for is
   not a company without one: Humanoid's programmes and partners were never looked for (the search
   fell in a failed run) and the section drew that as two columns that did not exist. */
const SEARCHED = { founders: "founders", programs: "programmes and awards", partners: "partners" };

export default function TeamSection({ res, researching }) {
  const runId = res.streaming ? null : res.run_id ?? null;
  const [state] = useLookup(runId, "team");
  const [survey] = useLookup(runId, "investor_industry");
  // Not shown here, but the investor map reads the company's own rounds from the stored funding
  // lookup (api/main.py run_lookup "investor_industry"); without it, its backers' tiles lose their amounts.
  useLookup(runId, "funding");
  const [shown, setShown] = useState(null);
  useEffect(() => { if (state.data) setShown(state.data); }, [state.data]);

  const dp = res.deep_profile || {};
  const lists = shown || { founders: dp.founders, advisors: dp.advisors, programs: dp.programs,
    investors: dp.commercial?.investors };
  const founders = dedupePeople((lists.founders || []).filter((f) => f?.name));
  const advisors = withoutListed(dedupePeople((lists.advisors || []).filter((a) => a?.name)), founders);
  // The reviewer's own changes, through Zorro, over the research (TeamEdits.jsx): theirs alone, marked.
  const myTeam = useMyTeam();
  const edits = myTeam?.edits || [];
  const undo = myTeam?.clear ? (e) => myTeam.clear(e.list, e.name) : null;
  const programs = withEdits((lists.programs || []).filter((x) => x?.name), edits, "programmes");
  const investors = withEdits((lists.investors || []).filter((x) => x?.name), edits, "investors");
  const partners = withEdits((lists.partners || []).filter((x) => x?.name), edits, "partners");
  const customers = withEdits(namedCustomers(res), edits, "customers");
  // The sector the Team agent surveyed ("humanoid robotics"), which reads better than the run's
  // narrow niche; the niche until the agent has answered.
  const industry = String(survey.data?.sector || "").replace(/[.\s]+$/, "") || res.trend?.niche || "";
  const company = res.company || "";
  const empty = !founders.length && !advisors.length && !programs.length && !investors.length && !partners.length && !customers.length;
  const unsearched = Array.isArray(shown?.searched) ? Object.keys(SEARCHED).filter((k) => !shown.searched.includes(k)) : [];

  return (
    <Section id="profile-team-ecosystem">
      <div className="team-head">
        <h3>Team &amp; ecosystem</h3>
      </div>
      <div className={`team-layout${runId != null ? " with-map" : ""}`}>
        <div className="team-main">
          {state.error && <ErrorBox message={state.error} />}
          {empty && (
            <p className="muted" style={{ margin: 0 }}>
              {researching ? "Still researching founders, advisors and programmes…" : "No researched team data."}
            </p>
          )}
          <TeamPeople founders={founders} advisors={advisors} />
          <div className="team-cols">
            <Column icon={iconCoins} label="Investors" items={investors} kind="investor" onUndo={undo} />
            <Column icon={iconTrophy} label="Programmes and awards" items={programs} kind="programme" onUndo={undo} />
            <Column icon={iconHandshake} label="Partners" items={partners} kind="partner" onUndo={undo} />
            <Column icon={iconCustomer} label="Customers" items={customers} kind="customer" onUndo={undo} />
          </div>
          {state.loading && (
            <p className="muted team-status" role="status">Searching the web for founders, programmes, awards and partners…</p>
          )}
          {!state.loading && unsearched.length > 0 && (
            <p className="muted team-status" role="status">
              The search for {unsearched.map((k) => SEARCHED[k]).join(", ")} did not answer, so some may be missing here.
              It is tried again on a later visit.
            </p>
          )}
        </div>
        {runId != null && (
          <InvestorMap state={survey} industry={industry} company={company} backers={investors.map((x) => x.name)} />
        )}
      </div>
    </Section>
  );
}
