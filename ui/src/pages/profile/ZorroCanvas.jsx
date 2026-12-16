import React, { useRef, useState } from "react";
import { iconClose, iconPlus } from "@siemens/ix-icons/icons";
import Icon from "../../components/Icon.jsx";
import { useZorro, useZorroCanvas } from "../../components/zorro/Zorro.jsx";
import ZorroBot from "../../components/zorro/ZorroBot.jsx";
import { canvasTopic } from "../../components/zorro/topics.js";
import { canColorEach } from "../../components/zorro/canvasEdits.js";
import Section from "./Section.jsx";
import Refs, { numberSources } from "./SourceRefs.jsx";

/* Zorro's canvas: the tables and charts the reviewer asked him for about this startup and its industry
   (core/chat.py CANVAS → api/store.py my_canvas). Theirs alone, newest first. Each is a spec the
   server validated and kept only with the sources its reply cited, so every figure drawn here carries
   its references. Charts are drawn here, in the page's own theme: one y-axis, series in the design
   system's categorical order (never cycled — six at most), thin marks, recessive grid, a legend for
   two or more series, a tooltip on every mark, and the numbers as a table for screen readers. */

const W = 560, H = 280, M = { top: 12, right: 12, bottom: 34, left: 48 };
const IW = W - M.left - M.right, IH = H - M.top - M.bottom;

function niceMax(v) {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((x) => x >= v);
}
const fmt = (v) => (Math.abs(v) >= 1000 ? v.toLocaleString(undefined, { maximumFractionDigits: 0 })
  : v.toLocaleString(undefined, { maximumFractionDigits: 2 }));
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/* The chart as drawn: its stored style applied to its figures. Sorting reorders the bars by the first
   series; a bar's colour stays with its company (`hue`, its index before sorting), never its rank. */
function drawn(item) {
  const style = item.style || {};
  let order = item.labels.map((_, i) => i);
  if (style.sort) {
    const v = item.series[0].values;
    order = [...order].sort((a, b) => (style.sort === "asc" ? v[a] - v[b] : v[b] - v[a]));
  }
  return {
    ...item, hue: order, eachColour: style.color_by === "category" && canColorEach(item), highlight: style.highlight || "",
    labels: order.map((i) => item.labels[i]),
    series: item.series.map((s) => ({ ...s, values: order.map((i) => s.values[i]) })),
  };
}

function Axes({ max, labels, step }) {
  // Round ticks: a 2.5 or 5 top splits in fifths (500s), the rest in quarters.
  const lead = max / 10 ** Math.floor(Math.log10(max));
  const n = lead === 2.5 || lead === 5 ? 5 : 4;
  const ticks = Array.from({ length: n + 1 }, (_, i) => (i / n) * max);
  return (
    <g className="zc-axes" aria-hidden="true">
      {ticks.map((t) => {
        const y = M.top + IH - (t / max) * IH;
        return (
          <g key={t}>
            <line x1={M.left} x2={W - M.right} y1={y} y2={y} className={t === 0 ? "zc-base" : "zc-grid"} />
            <text x={M.left - 6} y={y + 4} textAnchor="end">{fmt(t)}</text>
          </g>
        );
      })}
      {labels.map((l, i) => (
        <text key={i} x={M.left + step * (i + 0.5)} y={H - 12} textAnchor="middle">{clip(l, Math.max(4, Math.floor(step / 7)))}</text>
      ))}
    </g>
  );
}

function BarChart({ item }) {
  const { labels, series, unit, hue, eachColour, highlight } = item;
  const max = niceMax(Math.max(0, ...series.flatMap((s) => s.values)));
  const step = IW / labels.length;
  const group = Math.min(step * 0.7, 28 * series.length + 2 * (series.length - 1));
  const bar = (group - 2 * (series.length - 1)) / series.length;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="zc-svg" role="img" aria-label={item.title}>
      <Axes max={max} labels={labels} step={step} />
      {labels.map((l, i) => series.map((s, k) => {
        const v = Math.max(0, s.values[i]);
        const h = (v / max) * IH;
        const x = M.left + step * i + (step - group) / 2 + k * (bar + 2);
        return (
          <path key={`${i}-${k}`} className={`zc-mark zc-s${(eachColour ? hue[i] : k) + 1}${highlight && l !== highlight ? " zc-dim" : ""}`}
            d={`M${x},${M.top + IH} v${-Math.max(0, h - 4)} q0,-4 4,-4 h${Math.max(0, bar - 8)} q4,0 4,4 v${Math.max(0, h - 4)} z`}>
            <title>{`${l}${series.length > 1 ? ` · ${s.name}` : ""}: ${fmt(s.values[i])}${unit ? ` ${unit}` : ""}`}</title>
          </path>
        );
      }))}
    </svg>
  );
}

function LineChart({ item }) {
  const { labels, series, unit } = item;
  const max = niceMax(Math.max(0, ...series.flatMap((s) => s.values)));
  const step = IW / labels.length;
  const pt = (v, i) => [M.left + step * (i + 0.5), M.top + IH - (Math.max(0, v) / max) * IH];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="zc-svg" role="img" aria-label={item.title}>
      <Axes max={max} labels={labels} step={step} />
      {series.map((s, k) => (
        <g key={k} className={`zc-s${k + 1}`}>
          <polyline className="zc-line" points={s.values.map((v, i) => pt(v, i).join(",")).join(" ")} />
          {s.values.map((v, i) => {
            const [x, y] = pt(v, i);
            return (
              <g key={i} className="zc-point">
                <circle cx={x} cy={y} r="12" className="zc-hit" />
                <circle cx={x} cy={y} r="4" className="zc-dot" />
                <title>{`${labels[i]}${series.length > 1 ? ` · ${s.name}` : ""}: ${fmt(v)}${unit ? ` ${unit}` : ""}`}</title>
              </g>
            );
          })}
        </g>
      ))}
    </svg>
  );
}

function DataTable({ item, hidden }) {
  const rowsOf = "rows" in item;
  const head = rowsOf ? item.columns : ["", ...item.series.map((s) => s.name || item.unit || "Value")];
  const rows = rowsOf ? item.rows : item.labels.map((l, i) => [l, ...item.series.map((s) => fmt(s.values[i]))]);
  return (
    <div className={hidden ? "sr-only" : "zc-table-wrap"}>
      <table className="zc-table">
        <thead><tr>{head.map((h, i) => <th key={i} scope="col">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => (j === 0 ? <th key={j} scope="row">{c}</th> : <td key={j}>{c}</td>))}</tr>)}</tbody>
      </table>
    </div>
  );
}

/* How the card is drawn, changed in place: no search, no new chart. Changing what it says is Zorro's. */
function Tools({ item, canvas, cardRef }) {
  const [busy, setBusy] = useState(false);
  const set = async (patch) => {
    setBusy(true);
    try { await canvas.restyle(item.id, patch); } catch { /* the card keeps its old look */ } finally { setBusy(false); }
  };
  const chartable = !("rows" in item);
  const sort = item.style?.sort || "";
  const each = item.style?.color_by === "category";
  return (
    <div className="zc-tools" aria-busy={busy}>
      {chartable && (
        <span className="zc-seg" role="group" aria-label="Show as">
          {["bar", "line", "table"].map((t) => (
            <button key={t} type="button" aria-pressed={item.type === t} disabled={busy} onClick={() => set({ type: t })}>
              {t[0].toUpperCase() + t.slice(1)}</button>
          ))}
        </span>
      )}
      {canColorEach(item) && (
        <button type="button" className="zc-tool" aria-pressed={each} disabled={busy}
          onClick={() => set({ color_by: each ? "series" : "category" })}>Colour each bar</button>
      )}
      {chartable && item.type !== "table" && (
        <button type="button" className="zc-tool" aria-pressed={!!sort} disabled={busy}
          onClick={() => set({ sort: sort === "desc" ? "asc" : sort === "asc" ? "" : "desc" })}>
          {sort === "desc" ? "Largest first" : sort === "asc" ? "Smallest first" : "Sort"}</button>
      )}
      <button type="button" className="zc-tool" onClick={() => canvas.email(item)}>Draft email</button>
      <button type="button" className="zc-tool zc-ask" onClick={() => canvas.edit(item, cardRef.current)}>
        <ZorroBot size={14} />Change with Zorro</button>
    </div>
  );
}

function Card({ item: stored, canvas }) {
  const cardRef = useRef(null);
  const item = "rows" in stored ? stored : drawn(stored);
  const { refs, list } = numberSources([item.sources]);
  const chart = item.type !== "table";
  return (
    <article ref={cardRef} className="zc-card" aria-labelledby={`zc-${item.id}`}>
      <header className="zc-head">
        <h4 id={`zc-${item.id}`}>{item.title}{item.unit && !item.title.includes(item.unit) && <span className="muted"> · {item.unit}</span>}<Refs nums={refs[0]} list={list} /></h4>
        <button type="button" className="zc-remove" aria-label={`Remove ${item.title}`} title="Remove" onClick={() => canvas.remove(item.id)}>
          <Icon icon={iconClose} size={14} /></button>
      </header>
      {item.type === "bar" && <BarChart item={item} />}
      {item.type === "line" && <LineChart item={item} />}
      {chart && item.series.length > 1 && (
        <p className="zc-legend">{item.series.map((s, k) => <span key={k}><i className={`zc-key zc-s${k + 1}`} aria-hidden="true" />{s.name}</span>)}</p>
      )}
      <DataTable item={item} hidden={chart} />
      {item.note && <p className="zc-note">{item.note}</p>}
      <Tools item={stored} canvas={canvas} cardRef={cardRef} />
    </article>
  );
}

/* The way onto the canvas: one large tile, the whole of it a button, lit on hover. Empty, it is the
   canvas; with charts drawn, it is the last card of the grid, the same size as they are: the product
   owner wanted it in the next empty spot after the charts, not pinned to the top left above them. */
function AddTile({ onOpen, empty, company }) {
  return (
    <button type="button" className={`zc-add${empty ? " zc-add-empty" : ""}`} onClick={onOpen}>
      <span className="zc-add-plus" aria-hidden="true"><Icon icon={iconPlus} size={28} /></span>
      <span className="zc-add-title">Customize your search with Zorro</span>
      {empty && (
        <span className="zc-add-hint">Compare {company || "this startup"} with its competitors, chart funding in its industry, or ask
          what the app's databases hold. What he draws stays here, for you.</span>
      )}
    </button>
  );
}

export default function ZorroCanvas({ res }) {
  const canvas = useZorroCanvas();
  const zorro = useZorro();
  if (!canvas || !zorro) return null;
  const sector = res.trend?.niche || "";
  const open = (e) => zorro(canvasTopic(res.company, sector), e.currentTarget);
  return (
    <Section id="profile-zorro-canvas">
      <div className="zc-top">
        <h3>Zorro canvas</h3>
      </div>
      {canvas.items.length === 0 ? <AddTile empty company={res.company} onOpen={open} /> : (
        <div className="zc-grid">
          {canvas.items.map((item) => <Card key={item.id} item={item} canvas={canvas} />)}
          <AddTile onOpen={open} />
        </div>
      )}
    </Section>
  );
}
