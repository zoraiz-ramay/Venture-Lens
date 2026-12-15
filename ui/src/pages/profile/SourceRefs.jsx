import React from "react";

/* Sources as superscript numbers: ¹ ² ³ after the thing they back, each a link to its page with the
   page's name as its tooltip and accessible name. The product owner asked for these in place of
   "Source: <long page title>" lines — the reference stays one click away, the panel stops being a
   list of links. Numbers are shared across one panel, so a page cited twice keeps its number. */

/** [[sources…], …] → { refs: [[n…], …], list: [{title, url}] } — one number per distinct page. */
export function numberSources(groups) {
  const list = [];
  const index = new Map();
  const refs = groups.map((sources) => [...new Set((sources || []).filter((s) => s?.url).map((s) => {
    if (!index.has(s.url)) { index.set(s.url, list.length + 1); list.push({ title: s.title || "", url: s.url }); }
    return index.get(s.url);
  }))]);
  return { refs, list };
}

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; }
}

export default function Refs({ nums = [], list = [] }) {
  if (!nums.length) return null;
  return (
    <sup className="refs">
      {nums.map((n) => {
        const s = list[n - 1];
        const name = s.title && !/^https?:/.test(s.title) ? s.title : hostOf(s.url);
        return <a key={n} href={s.url} target="_blank" rel="noopener noreferrer" title={name} aria-label={`Source ${n}: ${name}`}>{n}</a>;
      })}
    </sup>
  );
}
