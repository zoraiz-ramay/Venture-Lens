import React from "react";
import {
  iconBarchartHorizontal, iconBuilding1, iconCoins, iconGlobe, iconInfo, iconLegal, iconPiechart, iconRocket, iconWarning,
} from "@siemens/ix-icons/icons";
import Icon from "../../components/Icon.jsx";

export const isUrl = (u) => /^https?:\/\//.test(u || "");

/* The figures in a sentence, set in bold so the eye lands on them: "36.1% CAGR", "$ 815 Million",
   "zero funding events", "four companies". Only typography — the words are the record's own. */
const FIGURE = /([$€£]\s?\d[\d.,]*(?:\s?(?:million|billion|bn|[mbk])\b)?|\d[\d.,]*\s?%|\b\d[\d.,]*\s?(?:million|billion|bn)\b|\b(?:zero|no|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\b(?=\s+(?:funding|compan(?:y|ies)|dated|events?|rounds?|regulations?|competitors?|investors?|deals?)\b))/gi;

export function Figures({ text }) {
  const parts = String(text || "").split(FIGURE);
  return parts.map((p, i) => (i % 2 ? <strong key={i} className="mk-fig">{p}</strong> : p));
}

/* The trend stage writes its signals as "Area: clause". The area picks an icon, so a reader finds
   "Funding" or "Competitors" by shape before reading; an area it does not know gets a neutral one. */
const AREAS = [
  [/fund|invest|capital|financ/i, iconCoins],
  [/compet|rival|peer/i, iconBarchartHorizontal],
  [/market|size|growth|cagr/i, iconPiechart],
  [/momentum|news|adoption|milestone|traction/i, iconRocket],
  [/geo|region|countr/i, iconGlobe],
  [/polic|regulat|govern/i, iconLegal],
  [/customer|corporate|partner/i, iconBuilding1],
];

/* "Funding: zero funding events cited." reads faster as a label and a clause. They used to be styled
   as success "reason" bars whatever they said, so "zero funding events" looked like good news; a
   card here has no tone, and only a risk is marked as one. */
export function splitSignal(s) {
  const m = String(s).match(/^([^:]{2,28}):\s*([\s\S]+)$/);
  return m ? [m[1], m[2].charAt(0).toUpperCase() + m[2].slice(1)] : ["Signal", String(s)];
}

export default function MarketSignalCards({ signals, risks }) {
  if (!signals.length && !risks.length) return <p className="mk-empty">No discrete signals extracted.</p>;
  const rows = [
    ...signals.map((s) => { const [area, text] = splitSignal(s); return { area, text, icon: AREAS.find(([re]) => re.test(area))?.[1] || iconInfo }; }),
    ...risks.map((r) => ({ area: "Risk", text: String(r), icon: iconWarning, risk: true })),
  ];
  return (
    <ul className="mk-sigs" aria-label="Signals and risks">
      {rows.map((r, i) => (
        <li key={i} className={`mk-sig${r.risk ? " risk" : ""}`}>
          <span className="mk-sig-icon" aria-hidden="true"><Icon icon={r.icon} size={18} /></span>
          <span className="mk-sig-body"><span className="mk-k">{r.area}</span><span className="mk-sig-text"><Figures text={r.text} /></span></span>
        </li>))}
    </ul>
  );
}
