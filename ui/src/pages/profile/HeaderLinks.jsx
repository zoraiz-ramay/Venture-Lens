import React from "react";
import { iconBuilding2, iconGlobe, iconHierarchy, iconLink, iconLinkedinLogo } from "@siemens/ix-icons/icons";
import Icon from "../../components/Icon.jsx";
import WebSourced from "./WebSourced.jsx";

/* What used to be the Key facts section, by the company's name: the business model, the group it
   belongs to, and where the company lives online. A fact the run lacks is left out — there is no
   "Show missing fields" any more. A LinkedIn or Crunchbase URL recalled from model memory keeps its
   "unverified" chip here as everywhere (core/profile.py _recall_links_offline): it is a claim that a
   page exists, and a near-namesake's page sends a reviewer to the wrong company. The Siemens
   relationship is not repeated here. */

/* The business model as its label alone ("B2B"), never the sentence after it: "B2B: develops humanoid
   robots for industrial use" repeated the summary just above it. A model with no short label is left out. */
export function modelLabel(text) {
  const head = String(text || "").split(/\s*[:—–]\s+|\s+-\s+/)[0].trim();
  return head && head.length <= 30 ? head : "";
}

const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; } };

function Out({ href, icon, children, src, field }) {
  return (
    <span className="ph-link">
      <a href={href} target="_blank" rel="noopener noreferrer"><Icon icon={icon} size={14} />{children}</a>
      {/* Only the warning is shown here: a "web" chip beside a link is noise — the link is the page.
          A recalled URL still says "unverified" (CLAUDE.md: _recall_links_offline). */}
      {src?.origin === "llm" && <WebSourced src={src} field={field} />}
    </span>
  );
}

export default function HeaderLinks({ res }) {
  const p = res.profile || {}, dp = res.deep_profile || {}, psrc = res.profile_sources || {};
  const model = modelLabel(p["Business model"]);
  const group = String(dp.parent_group || "").trim();
  if (!model && !group && !p.website && !p.linkedin_url && !p.crunchbase_url) return null;
  return (
    <p className="ph-links">
      {model && <span className="ph-fact" title="Business model"><Icon icon={iconBuilding2} size={14} />{model}</span>}
      {group && <span className="ph-fact" title="Part of group"><Icon icon={iconHierarchy} size={14} />Part of {group}</span>}
      {p.website && <Out href={p.website} icon={iconGlobe}>{hostOf(p.website)}</Out>}
      {p.linkedin_url && <Out href={p.linkedin_url} icon={iconLinkedinLogo} src={psrc.linkedin_url} field="LinkedIn URL">LinkedIn</Out>}
      {p.crunchbase_url && <Out href={p.crunchbase_url} icon={iconLink} src={psrc.crunchbase_url} field="Crunchbase URL">Crunchbase</Out>}
    </p>
  );
}
