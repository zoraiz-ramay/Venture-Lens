import React from "react";
import ErrorBox from "../../components/ErrorBox.jsx";

/* The major investors in the company's field, as a stock-market style treemap: each tile is an
   investor, sized by what it has invested in the field (the Team & ecosystem agent, lookup
   "investor_industry"), the company's own backers in their own colour. Every tile is a figure the
   research states. Tiles are laid out by the squarified algorithm, in percentages, so the map needs
   no measuring.

   A tile shows the investor and how much it put into the field, and that is all: no tile opens a
   detail. The startup's own investors once did, and the product owner dropped every name's detail
   to save the model calls behind them; the amount is in each tile's tooltip. */

const SCALE = { k: 1e-3, thousand: 1e-3, m: 1, mn: 1, million: 1, b: 1e3, bn: 1e3, billion: 1e3 };
/** "$152 million" → 152 (millions, in the figure's own currency); null when not stated. */
export function amountMillions(text) {
  const m = String(text || "").replace(/,/g, "").match(/(\d+(?:\.\d+)?)\s*(k|thousand|mn|m|million|bn|b|billion)?\b/i);
  if (!m) return null;
  const n = Number(m[1]);
  return m[2] ? n * SCALE[m[2].toLowerCase()] : n / 1e6;
}

/** Tile sizes: the amount where one is stated; a deal count only when no amount is, so one map
    never mixes the two units. An investor with only a deal count, beside others with amounts, gets
    a small tile rather than a guessed amount. */
export function tileValues(rows) {
  // total_eur: the agent's rounds added up and converted on the server; the text only for older data.
  const amounts = rows.map((r) => (r.total_eur > 0 ? r.total_eur / 1e6 : amountMillions(r.total)));
  const any = amounts.some((a) => a != null && a > 0);
  const smallest = Math.min(...amounts.filter((a) => a != null && a > 0));
  return rows.map((r, i) => {
    if (any) return amounts[i] > 0 ? amounts[i] : smallest * 0.4;
    return Math.max(1, Number(String(r.deals || "").match(/\d+/)?.[0] || 1));
  });
}

/** Squarified treemap (Bruls, Huizing, van Wijk) of values sorted largest first, in a w×h box. */
export function squarify(items, box) {
  const total = items.reduce((a, n) => a + n.value, 0) || 1;
  const nodes = items.map((n) => ({ ...n, area: (n.value / total) * box.w * box.h }));
  const out = [];
  let r = { ...box };
  const worst = (row, side) => {
    const s = row.reduce((a, n) => a + n.area, 0);
    const max = Math.max(...row.map((n) => n.area)), min = Math.min(...row.map((n) => n.area));
    return Math.max((side * side * max) / (s * s), (s * s) / (side * side * min));
  };
  const place = (row) => {
    const s = row.reduce((a, n) => a + n.area, 0);
    if (r.w >= r.h) {
      const w = s / r.h;
      let y = r.y;
      row.forEach((n) => { const h = n.area / w; out.push({ ...n, x: r.x, y, w, h }); y += h; });
      r = { x: r.x + w, y: r.y, w: r.w - w, h: r.h };
    } else {
      const h = s / r.w;
      let x = r.x;
      row.forEach((n) => { const w = n.area / h; out.push({ ...n, x, y: r.y, w, h }); x += w; });
      r = { x: r.x, y: r.y + h, w: r.w, h: r.h - h };
    }
  };
  let row = [];
  for (const n of nodes) {
    const side = Math.min(r.w, r.h);
    if (!row.length || worst([...row, n], side) <= worst(row, side)) row.push(n);
    else { place(row); row = [n]; }
  }
  if (row.length) place(row);
  return out;
}

// Wider than tall, so the map sits beside the team rather than towering over it.
const BOX = { x: 0, y: 0, w: 100, h: 64 };

/** "Prime Movers Lab" → "PML", "Aglaé Ventures" → "AV": up to three capitals for a tile too small for the name. */
export function initialsOf(name) {
  return String(name || "").split(/[\s-]+/).filter((w) => /^\p{L}/u.test(w) && !/^(and|of|the|&)$/i.test(w))
    .slice(0, 3).map((w) => w[0].toUpperCase()).join("") || "?";
}

/** "6" → "6 deals"; a figure that already says what it counts ("6 deals", "12 portfolio companies") stays. */
export function dealsText(d) {
  const v = String(d || "").trim();
  return !v ? "" : /[a-z]/i.test(v) ? v : `${v} deals`;
}

const key = (s) => String(s || "").trim().toLowerCase();

export default function InvestorMap({ state, industry, company, backers = [] }) {
  const data = state.data || {};
  const rows = (data.investors || []).slice(0, 16);
  const values = tileValues(rows);
  const items = rows.map((r, i) => ({ ...r, value: values[i] })).sort((a, b) => b.value - a.value);
  const tiles = squarify(items, BOX);
  const top = items[0]?.value || 1;
  const field = industry || "this field";
  const own = new Set(backers.map(key));

  return (
    <section className="imap" aria-labelledby="imap-title">
      <div className="imap-head">
        <h4 id="imap-title">Major investors in {field}</h4>
      </div>
      {state.loading && <div className="imap-skel" role="status" aria-label="The Team agent is researching the major investors in this field" />}
      {state.error && <ErrorBox message={state.error} />}
      {!state.loading && !state.error && !tiles.length && (
        <p className="muted imap-empty">{data.note || `No investor in ${field} could be sized from a source.`}</p>
      )}
      {tiles.length > 0 && (
        <>
          <ul className="imap-grid" aria-label={`Major investors in ${field}, sized by amount invested`}>
            {tiles.map((t) => {
              const share = Math.round(30 + 60 * (t.value / top));
              const small = t.w * t.h < 180;
              // Too narrow for a word to fit: the initials, with the name as the tooltip and label.
              const tiny = t.w < 10 || t.w * t.h < 70;
              return (
                <li key={t.name} className={`imap-tile${t.backs_company || own.has(key(t.name)) ? " ours" : ""}${small ? " small" : ""}${tiny ? " tiny" : ""}`}
                  style={{ left: `${t.x}%`, top: `${(t.y / BOX.h) * 100}%`, width: `${t.w}%`, height: `${(t.h / BOX.h) * 100}%`, "--imap-fill": `${share}%` }}
                  data-zorro-investor={t.name} data-zorro-industry={industry || undefined}>
                  {(() => {
                    const fig = t.total || dealsText(t.deals);
                    const ours = t.backs_company || own.has(key(t.name));
                    const label = `${t.name}: ${fig || "amount not stated"}${ours ? `, backs ${company}` : ""}`;
                    const face = (<>
                      {tiny ? <span className="imap-initials" aria-hidden="true">{initialsOf(t.name)}</span>
                        : <span className="imap-name">{t.name}</span>}
                      {!small && fig && <span className="imap-fig">{fig}</span>}
                    </>);
                    // The amount is always in the tooltip, for a tile too small to print it.
                    // No tile opens anything: an investor's detail went with the other names' (TeamSection.jsx).
                    return <span className="imap-face" role="img" title={`${t.name}${fig ? ` · ${fig}` : ""}`} aria-label={label}>{face}</span>;
                  })()}
                </li>
              );
            })}
          </ul>
          {/* What a tile's size is — the rounds each investor backed, since per-investor amounts are
              rarely published — is the legend's tooltip and each investor's detail. */}
          <p className="imap-legend" title="Each tile is sized by the rounds that investor backed in this sector">
            <span className="imap-key ours" aria-hidden="true" />Backs {company || "this startup"}
            <span className="imap-key" aria-hidden="true" />Others</p>
        </>
      )}
    </section>
  );
}
