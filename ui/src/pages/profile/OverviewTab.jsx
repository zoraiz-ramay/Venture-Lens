import React, { useState } from "react";
import { iconBarchart, iconCalendar, iconCoins, iconLocation, iconUndo, iconUserGroup, iconWarning } from "@siemens/ix-icons/icons";
import HelpTip from "../../components/HelpTip.jsx";
import Icon from "../../components/Icon.jsx";
import { useMyFields } from "../../components/zorro/Zorro.jsx";
import { ExtLink } from "../../components/widgets.jsx";
import Section from "./Section.jsx";
import WebSourced from "./WebSourced.jsx";
import BusinessFlow from "./BusinessFlow.jsx";
import { CompanySignals } from "./MarketSignals.jsx";
import TeamSection from "./TeamSection.jsx";
import ProfileFit from "./ProfileFit.jsx";
import ZorroCanvas from "./ZorroCanvas.jsx";
import { formatMoney } from "./scoring/presentation.js";
import { bandConflict, fundingHeadline } from "./text.js";


/* Where the displayed headcount actually came from.
   A reviewer opens LinkedIn, reads a different number, and concludes the app is wrong. It is not:
   the figure is cited, and the aggregators that publish a citable count (Growjo, Latka) lag
   LinkedIn by months. Naming the year the citation is FROM turns "wrong" into "stale", which is
   the true and actionable reading. Only claimed when the series genuinely backs the number on
   screen — a year attached to a figure it did not produce would be worse than no year at all. */
function reportedAsOf(headline, points) {
  const pts = points || [];
  if (!pts.length || !String(headline || "").trim()) return null;
  const last = pts[pts.length - 1];
  return String(last.count) === String(headline).trim() ? last : null;
}

/* LinkedIn's own figure, when a result snippet carried it. Shown BESIDE the cited count rather
   than replacing it: LinkedIn is the freshest public number and the one a reviewer will check, but
   it is a self-reported band on a page we cannot cite per-datapoint, so it does not get to
   overwrite a sourced count. A count inside the band agrees with it; only one outside it is a
   conflict, and that is marked on the tile rather than explained in a paragraph further down. */
function LinkedInBand({ headcount, band, source }) {
  if (!band || String(band).trim() === String(headcount).trim()) return null;
  const conflict = bandConflict(headcount, band);
  return (
    <dd className="s">
      {conflict && <span className="metric-conflict"><Icon icon={iconWarning} size={14} /> conflicting</span>}
      {conflict && <HelpTip id="metric-employees-conflict" label="Why the headcounts differ"
        text={`LinkedIn lists ${band} employees. Company pages update faster than the aggregators the count `
          + "is cited from, so a mismatch usually means the citation has aged rather than that it is wrong."} />}
      {conflict && " · "}LinkedIn {source ? <ExtLink href={source}>{band}</ExtLink> : band}
    </dd>
  );
}

/* Revenue, read from the traction rubric's revenue division (core/traction.py), which already
   holds the one thing a revenue figure needs: the source it was quoted from. The rubric only keeps
   a figure that is sourced and parses as revenue, so a tile that shows an amount always shows its
   link; a sourced mention without an amount says so, and nothing sourced is an em dash. */
const BASIS = { arr: "ARR", mrr: "MRR × 12" };

/* Sales a revenue can be estimated from when none is published (core/profile._clean_sales):
   pre-orders, backlog, units sold… each a verbatim, sourced quote. Without a revenue figure the
   first one with an amount stands in on the tile as "≈ amount", labelled for what it is — an
   estimate from pre-orders, not revenue — and the traction score never reads it. */
const SALES = { preorders: "pre-orders", reservations: "reservations", backlog: "order backlog", orders: "orders",
  units_sold: "units sold", purchase_order: "purchase orders", loi: "letters of intent" };

function RevenueMetric({ division: d, sales = [] }) {
  let value = "—", note = "";
  if (d?.status === "evidenced") {
    value = d.value_eur != null ? formatMoney(d.value_eur) : "—";
    note = [BASIS[d.basis], d.stale ? "figure over 3 years old" : ""].filter(Boolean).join(" · ");
  } else if (d?.status === "zero_evidenced") {
    value = "Pre-revenue";
  } else if (d?.source_url) {
    note = "mentioned, no figure";
  }
  const revenue = d?.status === "evidenced";
  const lead = !revenue ? sales.find((s) => s.amount) : null;
  if (lead) value = `≈ ${lead.amount}`;
  return (
    <Fact icon={iconBarchart} label="Revenue" title={lead?.quote || d?.value || ""} value={value}>
      {lead && <dd className="s">estimated from {SALES[lead.kind] || "sales"}, not revenue · <ExtLink href={lead.source_url}>source</ExtLink></dd>}
      {!lead && d?.source_url && <dd className="s">{note && `${note} · `}<ExtLink href={d.source_url}>source</ExtLink></dd>}
      {!revenue && sales.filter((s) => s !== lead).map((s) => (
        <dd key={s.quote} className="s" title={s.quote}>{SALES[s.kind] || "sales"}: {s.amount || "reported"} · <ExtLink href={s.source_url}>source</ExtLink></dd>
      ))}
    </Fact>
  );
}

/* One row of the fact sheet: an icon, the label, the figure, then any notes about where the figure
   came from. A definition list rather than tiles or bullets: five label/value pairs read fastest as
   a column a reviewer can scan down, with the label first so the eye lands on the same place in
   every row. The icon is a landmark for that scan, never information — the label still says it. */
function Fact({ icon, label, value, title = "", children }) {
  const mine = useMyFields()?.byField?.[label];
  // data-zorro-field: clicked while Zorro is open, the row offers this metric's own questions.
  return (
    <div className={`metric${mine ? " mine" : ""}`} data-zorro-field={label}>
      <dt className="k"><span className="fact-icon" aria-hidden="true"><Icon icon={icon} size={18} /></span>{label}</dt>
      {mine ? <MyFigure mine={mine} /> : <><dd className="v" title={title}>{value}</dd>{children}</>}
    </div>
  );
}

/* A figure the reviewer set for themselves through Zorro. It replaces the profile's figure in their
   view only, and its tag ("Your figure", "Estimated"…) is what says so; what it rests on is the
   tooltip. The figure is a button: clicking it shows the undo for that box alone, so a sheet of saved
   figures is not a column of undo buttons. */
function MyFigure({ mine }) {
  const clear = useMyFields()?.clear;
  const [open, setOpen] = useState(false);
  return (
    <dd className="v mine-v">
      <button type="button" className="mine-value" aria-expanded={open} title={mine.basis || undefined}
        onClick={() => setOpen((v) => !v)}>
        {mine.value} <span className="answer-label">{mine.label}</span>
      </button>
      {open && clear && (
        <button type="button" className="mine-undo" aria-label={`Undo your ${mine.field.toLowerCase()} figure`}
          title="Undo" onClick={() => clear(mine.field)}><Icon icon={iconUndo} size={16} /></button>
      )}
    </dd>
  );
}

/* The company's figures, each once, each with its provenance chip. Stage is in the header. */
function FactSheet({ res }) {
  const p = res.profile || {}, dp = res.deep_profile || {}, psrc = res.profile_sources || {};
  const headcount = dp.employees || p.employees_count || p.employee_band || "";
  const asOf = reportedAsOf(headcount, dp.employees_over_time);
  const funding = fundingHeadline(p.funding);
  return (
    <Section id="profile-key-metrics" className="panel fact-sheet">
      <h3>Key metrics</h3>
      <dl>
        <Fact icon={iconUserGroup} label="Employees"
          value={<>{headcount || "—"} <WebSourced src={psrc.employees_count} field="employees" /></>}>
          {asOf && <dd className="s">as reported {asOf.year} · <ExtLink href={asOf.source_url}>source</ExtLink></dd>}
          <LinkedInBand headcount={headcount} band={dp.linkedin_size_band} source={dp.linkedin_size_source || p.linkedin_url} />
        </Fact>
        <Fact icon={iconCalendar} label="Founded"
          value={<>{p.founded_year || "—"} <WebSourced src={psrc.founded_year} field="founded year" /></>} />
        {/* The headline round; the rest of the funding text ("total reported as $270M by …") is the
            tooltip, so the row holds one figure. */}
        <Fact icon={iconCoins} label="Funding" title={p.funding || ""}
          value={<>{funding.headline || "—"}{p.funding && <> <WebSourced src={psrc.funding} field="funding" /></>}
            {funding.detail && <> <HelpTip id="metric-funding-detail" label="More about funding" text={funding.detail} /></>}</>} />
        <RevenueMetric division={(res.traction?.divisions || []).find((d) => d.id === "revenue")}
          sales={dp.commercial?.sales || []} />
        <Fact icon={iconLocation} label="Location" title={p.hq || ""}
          value={<>{p.hq || "—"}{p.hq && <> <WebSourced src={psrc.hq} field="location" /></>}</>} />
      </dl>
    </Section>
  );
}

export default function OverviewTab({ res, onOpenView, basic, onRun }) {
  // The profile reaches the page before its recall nets finish (core/pipeline.py), and an empty
  // list then means "not found yet", not "not found". Only a streaming partial carries the flag.
  const researching = Boolean(res.streaming && res.profile_researching);

  /* A single column of sections, with one deliberate exception at the top. The rail lives in
     ProfileLayout and navigates the whole profile.

     The Profile view describes the company; the score, route, risk and next step are Scoring &
     Fit's alone. It opens on the figures and the business side by side — the fact sheet beside
     the "how it works" hub — because together they are the one-screen answer to "what is this
     company", and the product owner asked for them as a pair. They share a top, so the rail marks
     the later of the two while the pair is in view (the cost ScoreGrid already accepts). Everything
     below stays one column. The old Key facts (website, LinkedIn, Crunchbase, business model, group)
     are in the header now, by the company's name. Reference customers live in Team & ecosystem
     now (a column beside investors), and the headcount trend was taken off the profile. */
  return (
    <>
      <div className="profile-glance">
        <ProfileFit res={res} basic={basic} onRun={onRun} />
        <FactSheet res={res} />
        <BusinessFlow res={res} />
      </div>

      <TeamSection res={res} researching={researching} />

      <CompanySignals res={res} />

      <ZorroCanvas res={res} />
    </>
  );
}
