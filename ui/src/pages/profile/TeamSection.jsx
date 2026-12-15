import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { iconCoins, iconCustomer, iconHandshake, iconTrophy } from "@siemens/ix-icons/icons";
import ConfirmedTag from "../../components/ConfirmedTag.jsx";
import ErrorBox from "../../components/ErrorBox.jsx";
import Icon from "../../components/Icon.jsx";
import { CustomerDetail, PartnerDetail, ProgrammeDetail } from "./EcosystemDetail.jsx";
import InvestorDetail from "./InvestorDetail.jsx";
import InvestorMap from "./InvestorMap.jsx";
import Section from "./Section.jsx";
import TeamPeople from "./TeamPeople.jsx";
import { EditContext, TAG, editFor, withEdits } from "./TeamEdits.jsx";
import { useMyTeam } from "../../components/zorro/Zorro.jsx";
import { findByName, namedCustomers } from "./ecosystem.js";
import { dedupePeople, withoutListed } from "./people.js";
import { useLookup } from "./scoring/TractionLookup.jsx";

/* Team & ecosystem: the founders and the external validation behind them — investors, programmes,
   partners and reference customers. They are searched once: a full refresh of the evaluation reuses what any earlier run
   found (core/profile.research_profile(known_team)); a full refresh of the profile searches again. What it finds is stored and merged in after the run's own
   entries, so the evaluation's citations keep pointing at the same people, and it is carried into
   the next full evaluation. Until the stored record arrives the run's own lists are shown.

   Laid out in three: on the left the people and four columns of names (investors, programmes,
   partners, customers — each scrolling on its own when it is long); on the right the Team agent's
   map of the sector's major investors; and between them, once any name is picked in a column or on
   the map, that one name's detail. The columns carry no links: a name opens its detail, and the
   detail carries its sources as numbers. */
const NewTag = ({ item }) => (item?.new ? <span className="sig-new">New</span> : null);

/* Opening a detail turns the four columns into two by two and narrows the map; closing it turns them
   back. Each column and the map glide from where they were to where they are (FLIP: measure before
   and after, then animate the difference away), so the reader sees the boxes move rather than jump.
   Positions are read relative to the layout, so a scroll between two renders is not animated. */
const FLIP = ".team-col, .imap";
const FLIP_MS = 380;

function useGlide(ref, key) {
  const last = useRef(new Map());
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const base = root.getBoundingClientRect();
    const now = new Map();
    root.querySelectorAll(FLIP).forEach((el) => {
      const r = el.getBoundingClientRect();
      now.set(el.getAttribute("aria-label") || el.className, { el, x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height });
    });
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (!reduce && typeof Element !== "undefined" && Element.prototype.animate) {
      now.forEach((b, k) => {
        const a = last.current.get(k);
        if (!a || !b.w || !b.h || (a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h)) return;
        b.el.animate([
          { transformOrigin: "top left", transform: `translate(${a.x - b.x}px, ${a.y - b.y}px) scale(${a.w / b.w}, ${a.h / b.h})` },
          { transformOrigin: "top left", transform: "none" },
        ], { duration: FLIP_MS, easing: "cubic-bezier(.2, .8, .2, 1)" });
      });
    }
    last.current = now;
  }, [ref, key]);
}

function Column({ icon, label, items, kind, picked, onPick, children }) {
  if (!items.length) return null;
  return (
    <section className="team-col" aria-label={label}>
      <h4 className="team-col-head"><span className="team-col-icon" aria-hidden="true"><Icon icon={icon} size={14} /></span>
        <span className="team-col-label" title={label}>{label}</span>{children}</h4>
      <ul className="team-col-list">
        {items.map((x) => {
          const on = picked?.kind === kind && picked.name === x.name;
          const claimed = kind === "programme" && String(x.confidence || "").toLowerCase() === "self_asserted";
          return (
            <li key={x.name}>
              <button type="button" className={`team-pick${on ? " on" : ""}${x.mine?.op === "remove" ? " removed" : ""}`}
                aria-pressed={on} onClick={() => onPick(kind, x.name)}>
                {x.name}{claimed && <span className="muted"> · claimed</span>}
                {x.mine && <span className="answer-label team-mine">{TAG[x.mine.op]}</span>}
              </button>
              {/* No "New" beside a programme or award: the product owner found it noise in this list. */}
              <ConfirmedTag item={x} />{kind !== "programme" && <NewTag item={x} />}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export default function TeamSection({ res, researching }) {
  const runId = res.streaming ? null : res.run_id ?? null;
  const [state] = useLookup(runId, "team");
  const [survey] = useLookup(runId, "investor_industry");
  const [funding] = useLookup(runId, "funding");
  const baseCustomers = namedCustomers(res);
  const [agent] = useLookup(baseCustomers.length ? runId : null, "customers");
  const [shown, setShown] = useState(null);
  const [picked, setPicked] = useState(null);          // {kind, name}
  const layoutRef = useRef(null);
  useEffect(() => { if (state.data) setShown(state.data); }, [state.data]);

  const dp = res.deep_profile || {};
  const lists = shown || { founders: dp.founders, advisors: dp.advisors, programs: dp.programs,
    investors: dp.commercial?.investors };
  const founders = dedupePeople((lists.founders || []).filter((f) => f?.name));
  const advisors = withoutListed(dedupePeople((lists.advisors || []).filter((a) => a?.name)), founders);
  // The reviewer's own changes, through Zorro, over the research (TeamEdits.jsx): theirs alone, marked.
  const myTeam = useMyTeam();
  const edits = myTeam?.edits || [];
  const programs = withEdits((lists.programs || []).filter((x) => x?.name), edits, "programmes");
  const investors = withEdits((lists.investors || []).filter((x) => x?.name), edits, "investors");
  const partners = withEdits((lists.partners || []).filter((x) => x?.name), edits, "partners");
  const customers = withEdits(baseCustomers, edits, "customers");
  // The ecosystem agent researches the programmes and partners (lookup "relations") for their detail.
  const [relations] = useLookup(runId != null && (programs.length || partners.length) ? runId : null, "relations");
  const relationOf = (name) => findByName(relations.data?.relations, name);
  // The sector the Team agent surveyed ("humanoid robotics"), which reads better than the run's
  // narrow niche; the niche until the agent has answered.
  const industry = String(survey.data?.sector || "").replace(/[.\s]+$/, "") || res.trend?.niche || "";
  const pick = (kind, name) => setPicked((p) => (p?.kind === kind && p.name === name ? null : { kind, name }));
  const close = () => setPicked(null);
  const company = res.company || "";
  const empty = !founders.length && !advisors.length && !programs.length && !investors.length && !partners.length && !customers.length;

  let detail = null;
  if (picked?.kind === "investor") {
    detail = <InvestorDetail name={picked.name} industry={industry} company={company}
      survey={findByName(survey.data?.investors, picked.name)} profile={findByName(funding.data?.investors, picked.name)}
      backs={Boolean(findByName(investors, picked.name))} onClose={close} />;
  } else if (picked?.kind === "programme") {
    detail = <ProgrammeDetail item={findByName(programs, picked.name) || { name: picked.name }} found={relationOf(picked.name)}
      company={company} onClose={close} />;
  } else if (picked?.kind === "partner") {
    detail = <PartnerDetail item={findByName(partners, picked.name) || { name: picked.name }} found={relationOf(picked.name)}
      company={company} onClose={close} />;
  } else if (picked?.kind === "customer") {
    detail = <CustomerDetail item={findByName(customers, picked.name) || { name: picked.name }}
      found={findByName(agent.data?.customers, picked.name)} company={company} onClose={close} />;
  }

  const pickedEdit = picked ? editFor(edits, picked.kind, picked.name) : null;
  const editValue = pickedEdit ? { edit: pickedEdit, undo: myTeam?.clear && (() => myTeam.clear(pickedEdit.list, pickedEdit.name)) } : null;

  useGlide(layoutRef, Boolean(detail));

  return (
    <Section id="profile-team-ecosystem">
      <div className="team-head">
        <h3>Team &amp; ecosystem</h3>
      </div>
      <div ref={layoutRef} className={`team-layout${runId != null ? " with-map" : ""}${detail ? " with-detail" : ""}`}>
        <div className="team-main">
          {state.error && <ErrorBox message={state.error} />}
          {empty && (
            <p className="muted" style={{ margin: 0 }}>
              {researching ? "Still researching founders, advisors and programmes…" : "No researched team data."}
            </p>
          )}
          <TeamPeople founders={founders} advisors={advisors} />
          <div className="team-cols">
            <Column icon={iconCoins} label="Investors" items={investors} kind="investor" picked={picked} onPick={pick} />
            <Column icon={iconTrophy} label="Programmes and awards" items={programs} kind="programme" picked={picked} onPick={pick} />
            <Column icon={iconHandshake} label="Partners" items={partners} kind="partner" picked={picked} onPick={pick} />
            <Column icon={iconCustomer} label="Customers" items={customers} kind="customer" picked={picked} onPick={pick}>
              {/* The customer agent researches each account (lookup "customers"); its state in one dot. */}
              <span className={`agent-dot${agent.loading ? " busy" : ""}`} role="img"
                aria-label={agent.loading ? "Customer agent researching" : "Customer agent ready"}
                title={agent.loading ? "Customer agent: researching each account…"
                  : `Customer agent${agent.data?.retrieved_at ? ` · searched ${String(agent.data.retrieved_at).slice(0, 10)}` : ""}`} />
            </Column>
          </div>
          {agent.error && <ErrorBox message={agent.error} />}
        </div>
        <EditContext.Provider value={editValue}>{detail}</EditContext.Provider>
        {runId != null && (
          <InvestorMap state={survey} industry={industry} company={company}
            selected={picked?.kind === "investor" ? picked.name : null} onSelect={(name) => pick("investor", name)} />
        )}
      </div>
    </Section>
  );
}
