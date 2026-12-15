import React from "react";
import { iconArrowRight, iconTrendDownward, iconTrendUpward } from "@siemens/ix-icons/icons";
import { BandScale } from "../../components/charts.jsx";
import ConfirmedTag from "../../components/ConfirmedTag.jsx";
import Icon from "../../components/Icon.jsx";
import { SCORING_ON_PROFILE } from "./sections.js";
import Section from "./Section.jsx";
import MarketSignalCards, { Figures, isUrl } from "./MarketSignalCards.jsx";
import MarketSignals from "./MarketSignals.jsx";
import { MARKET_SCALES } from "./scoring/presentation.js";
import { Sources, hostOf } from "./scoring/TractionLookup.jsx";

/* Market & Risk, as one column of addressable sections, read as figures first and prose on demand.
 *
 * Each section states its own absence rather than disappearing. A run evaluated before the market
 * landscape wave existed has no competitors, and a rail entry that silently vanishes is
 * indistinguishable from a company with no competitors at all — one is a fact about our run, the
 * other a fact about the market, and they are opposite conclusions. An absence is one line, though:
 * a two-line explainer above "none cited" made an empty section as tall as a full one.
 *
 * The figures are "big number" tiles: a short title, the value at one size across every tile, and
 * context that gives it meaning — here the rubric's own bands with a marker where the value falls
 * (momentum on core/trend.py's five bands; size and growth on the Market score's, from the same cited
 * figure), so "$815 Million" reads as a small market and "36.1%" as very high growth without a
 * sentence saying so. The reasoning sits behind "How this was judged", and the results the trend read
 * (`trend.evidence`) are its sources. No chart plots a value the run does not hold: peers' amounts are
 * free text in mixed currencies, so they are not drawn, and competitors are never placed on axes.
 */
const initials = (name) => String(name || "?").replace(/[^\p{L}\p{N} ]/gu, " ").split(/\s+/).filter(Boolean)
  .slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "?";

// core/trend.py's bands, low to high, named as _TREND_LABELS names them. The run's label arrives
// with an emoji glyph, replaced by an iX icon.
const MOMENTUM_EDGES = [20, 40, 60, 80];
const MOMENTUM_BANDS = ["Declining / Niche", "Cooling", "Stable / Emerging", "Growing", "Strongly Growing"];
const directionOf = (m) => (m >= 60 ? ["up", iconTrendUpward] : m >= 40 ? ["flat", iconArrowRight] : ["down", iconTrendDownward]);

function Empty({ children }) {
  return <p className="mk-empty">{children}</p>;
}

/* The source as its site's name, named for what it sources: ten links all reading "source" are ten
   identical links to a screen reader. */
function Source({ url, of }) {
  if (!isUrl(url)) return null;
  return <a className="mk-src" href={url} target="_blank" rel="noopener noreferrer" aria-label={`${hostOf(url)}, source for ${of}`}>{hostOf(url)}</a>;
}

function Tile({ k, children, context, className = "" }) {
  return (
    <div className={`mk-tile ${className}`}>
      <span className="mk-k">{k}</span>
      <span className="mk-v">{children}</span>
      {context}
    </div>
  );
}

function Trend({ t, sources }) {
  const label = String(t.label || "").replace(/^[^\p{L}\p{N}]+/u, "");
  const scored = typeof t.momentum === "number";
  const [dir, icon] = scored ? directionOf(t.momentum) : ["", null];
  const band = scored ? MOMENTUM_EDGES.filter((e) => t.momentum >= e).length : -1;
  return (
    <Section id="market-trend">
      <h3>Market trend</h3>
      {t.niche && <p className="mk-niche"><span className="mk-k">Niche</span> {t.niche}</p>}
      <div className="mk-tiles">
        <Tile k="Momentum" className={`wide ${dir}`}
          context={scored && <>
            <BandScale edges={MOMENTUM_EDGES} min={0} max={100} value={t.momentum} active={band}
              label={`Momentum ${t.momentum} of 100: ${label}`} />
            {/* The five bands are equal, so their names sit one under each segment. */}
            <ol className="mk-bands" aria-hidden="true">
              {MOMENTUM_BANDS.map((b, i) => <li key={b} className={i === band ? "on" : ""}>{b}</li>)}</ol>
          </>}>
          {scored && <>{t.momentum}<small>/100</small></>}
          <span className="mk-verdict">{icon && <Icon icon={icon} size={18} />}{label}</span>
        </Tile>
      </div>
      {(t.basis || t.summary) && (
        <details className="mk-why">
          <summary>How this was judged</summary>
          {/* The counted evidence behind the number: the momentum rubric asks for it so a reviewer
              can see whether 85 rests on four cited rounds or on enthusiasm. */}
          {t.basis && <p><span className="mk-k">Counted</span> <Figures text={t.basis} /></p>}
          {t.summary && <p>{t.summary}</p>}
        </details>)}
      <Sources items={sources} label="Read from" />
    </Section>
  );
}

/* Where a cited figure falls on the Market score's bands, when the score read the same figure.
   Part of scoring, so it is shown only while scoring is on the profile (SCORING_ON_PROFILE). */
function Rubric({ criterion, figure, scale, value }) {
  if (!SCORING_ON_PROFILE) return null;
  if (!criterion || criterion.basis !== "cited_figure" || value == null) return null;
  return (
    <>
      <BandScale {...scale} value={value} active={criterion.score} label={`${criterion.label}: ${figure.value}, ${criterion.anchor}, ${criterion.score} of 5`} />
      <span className="mk-s">{criterion.anchor} · {criterion.score} of 5 in the Market score</span>
    </>
  );
}

function Size({ size, investors, searched, market }) {
  const has = size?.value || size?.cagr;
  const falling = /^\s*-/.test(size?.cagr || "");
  const crit = (id) => (market?.criteria || []).find((c) => c.id === id);
  const fig = market?.figures || {};
  return (
    <Section id="market-size">
      <h3>Market size</h3>
      {has ? (
        <div className="mk-tiles">
          {size.value && <Tile k={`Market size${size.as_of ? `, ${size.as_of}` : ""}`}
            context={<>
              <Rubric criterion={crit("market_size")} figure={fig.size} scale={MARKET_SCALES.market_size} value={fig.size?.eur} />
              {size.forecast_value && <span className="mk-s">{size.forecast_value}{size.forecast_year ? ` by ${size.forecast_year}` : ""}, forecast</span>}
            </>}>{size.value}</Tile>}
          {size.cagr && <Tile k="Growth a year (CAGR)" className={falling ? "down" : "up"}
            context={<Rubric criterion={crit("market_growth")} figure={fig.growth} scale={MARKET_SCALES.market_growth} value={fig.growth?.pct} />}>
            <Icon icon={falling ? iconTrendDownward : iconTrendUpward} size={20} />{size.cagr}</Tile>}
        </div>
      ) : (
        <Empty>{searched ? "No market size or growth figure was cited in the results." : "Not researched on this run. Re-evaluate to populate this."}</Empty>
      )}
      {has && isUrl(size.source_url) && <p className="mk-source">Source <Source url={size.source_url} of="the market size" /></p>}
      {investors.length > 0 && <>
        <h4 className="mk-sub">Investors active in this niche</h4>
        <ul className="mk-chips" aria-label="Investors active in this niche">
          {investors.map((inv, i) => (
            <li key={i} title={inv.note || undefined}><strong>{inv.name}</strong><Source url={inv.source_url} of={inv.name} /><ConfirmedTag item={inv} /></li>))}
        </ul>
      </>}
    </Section>
  );
}

function Competitors({ items, searched }) {
  return (
    <Section id="market-competitors">
      <h3>Competitors{items.length ? <span className="mk-count"> {items.length}</span> : null}</h3>
      {items.length ? (
        <ul className="mk-cards" aria-label="Competitors">
          {items.map((c, i) => (
            <li key={i} className="mk-card">
              <span className="org-mark" aria-hidden="true">{initials(c.name)}</span>
              <span className="mk-card-body">
                <strong>{c.name}</strong>
                {c.note && <span className="mk-note" title={c.note}>{c.note}</span>}
                <span className="mk-meta"><Source url={c.source_url} of={c.name} /><ConfirmedTag item={c} /></span>
              </span>
            </li>))}
        </ul>
      ) : (
        <Empty>{searched ? "The landscape search named no competitor that could be tied to this niche."
          : "Not researched on this run: competitors were added after it was evaluated. Re-evaluate to populate this."}</Empty>
      )}
    </Section>
  );
}

const PEER_FACTS = [["round", "Round"], ["amount", "Amount"], ["date", "Date"]];

function Peers({ items, searched }) {
  return (
    <Section id="market-peers">
      <h3>Funded peers{items.length ? <span className="mk-count"> {items.length}</span> : null}</h3>
      {items.length ? <>
        <p className="mk-lede">Who else raised in this niche: the nearest thing to a market price for the space.</p>
        <ul className="mk-cards" aria-label="Funded peers">
          {items.map((p, i) => (
            <li key={i} className="mk-card">
              <span className="org-mark" aria-hidden="true">{initials(p.company)}</span>
              <span className="mk-card-body">
                <strong>{p.company}</strong>
                <dl className="mk-facts">{PEER_FACTS.filter(([k]) => p[k]).map(([k, label]) => (
                  <div key={k}><dt>{label}</dt><dd>{p[k]}</dd></div>))}</dl>
                {p.investors && <span className="mk-note" title={p.investors}>Investors: {p.investors}</span>}
                <span className="mk-meta"><Source url={p.source_url} of={p.company} /><ConfirmedTag item={p} /></span>
              </span>
            </li>))}
        </ul>
      </> : (
        <Empty>{searched ? "No funding round in this niche was cited in the results." : "Not researched on this run. Re-evaluate to populate this."}</Empty>
      )}
    </Section>
  );
}

export default function MarketTab({ res }) {
  const t = res.trend || {};
  if (!t.label || t.method === "disabled") {
    // Recent signals are looked up on their own (core/market_signals.py), so a run with no trend
    // analysis still has them.
    return (<>
      <div className="empty"><div className="big">◔</div><h4>No market analysis</h4>
        <p>Trend analysis was disabled or returned nothing for this run.</p></div>
      <MarketSignals res={res} />
    </>);
  }
  const landscape = t.landscape || {};
  // A run from before the landscape wave has none of the four keys at all, which is a different
  // statement from a wave that ran and found nothing.
  const searched = Boolean(t.landscape);
  const sources = (t.evidence || []).filter((e) => isUrl(e.url)).map((e) => ({ title: "", url: e.url }));
  const market = res.market?.status === "assessed" ? res.market : null;
  return (
    <>
      <Trend t={t} sources={sources} />
      <Size size={landscape.market_size || null} investors={landscape.active_investors || []} searched={searched} market={market} />
      <Competitors items={landscape.competitors || []} searched={searched} />
      <Peers items={landscape.funded_peers || []} searched={searched} />
      <MarketSignals res={res} />
      <Section id="market-signals">
        <h3>Signals &amp; risks</h3>
        <MarketSignalCards signals={t.signals || []} risks={res.routing?.risks || []} />
        {(t.signals || []).length > 0 && <Sources items={sources} label="Read from" />}
      </Section>
    </>
  );
}
