import React from "react";
import { IxIconButton } from "@siemens/ix-react";
import { iconClose } from "@siemens/ix-icons/icons";
import Refs, { numberSources } from "./SourceRefs.jsx";
import { MineNote } from "./TeamEdits.jsx";

/* The middle panel of Team & ecosystem, opened from any of its columns: an investor (InvestorDetail),
   a programme, a partner or a customer. Each shows only what the research holds about that one
   name, with its sources as superscript numbers. */

export function DetailFrame({ title, onClose, children }) {
  return (
    <aside className="inv-detail" aria-labelledby="eco-detail-name">
      <div className="inv-detail-head">
        <h4 id="eco-detail-name">{title}</h4>
        <IxIconButton icon={iconClose} variant="subtle-tertiary" size="24" aria-label={`Close ${title}`} onClick={onClose} />
      </div>
      {children}
      <MineNote />
    </aside>
  );
}

const KIND = { pilot: "Pilot", deployment: "Deployment", contract: "Contract", investment: "Investment", partnership: "Partnership" };
const sourced = (url) => (url ? [{ title: "", url }] : []);
// A description stored before the agent cut at a word ends mid-word ("Schaeffler's global f"); say it is cut.
// The agent's prose is shown as text, so Markdown emphasis it slipped in ("**not reported**") is dropped.
const plain = (t) => String(t || "").replace(/\*\*|__/g, "").trim();
const finished = (t) => (/[.!?…)"”]$/.test(plain(t)) ? plain(t) : `${plain(t)}…`);

/* What the ecosystem agent found about a programme or partner (lookup "relations"): who they are and
   what they do with the startup, under the sources it read. */
function Found({ found, company, refs, list }) {
  if (!found) return null;
  return (
    <>
      {found.about && <div className="inv-block"><span className="eyebrow">Who they are</span>
        <p className="inv-text">{finished(found.about)}<Refs nums={refs} list={list} /></p></div>}
      {found.relationship && <div className="inv-block"><span className="eyebrow">With {company || "the startup"}</span>
        <p className="inv-text">{finished(found.relationship)}{found.date && !found.relationship.includes(found.date)
          ? <span className="muted"> · {found.date}</span> : null}<Refs nums={refs} list={list} /></p></div>}
    </>
  );
}

export function ProgrammeDetail({ item, found, company, onClose }) {
  const claimed = String(item.confidence || "").toLowerCase() === "self_asserted";
  const { refs, list } = numberSources([sourced(item.source_url), found?.sources]);
  return (
    <DetailFrame title={item.name} onClose={onClose}>
      {/* The membership's own evidence rides on its tag; the kind of programme is not repeated here. */}
      <p className="inv-tagline"><span className="inv-tag">{claimed ? "Company-claimed" : "Independently corroborated"}</span>
        <Refs nums={refs[0]} list={list} /></p>
      <Found found={found} company={company} refs={refs[1]} list={list} />
      {claimed && <p className="inv-basis">Found only on the company's own site; the programme publishes no member list to check against.</p>}
    </DetailFrame>
  );
}

export function PartnerDetail({ item, found, company, onClose }) {
  const { refs, list } = numberSources([sourced(item.source_url), found?.sources]);
  return (
    <DetailFrame title={item.name} onClose={onClose}>
      <div className="inv-block">
        <span className="eyebrow">Partnership</span>
        <p className="inv-text">{item.type ? `${item.type.charAt(0).toUpperCase()}${item.type.slice(1)} partner` : "Partner"}<Refs nums={refs[0]} list={list} /></p>
      </div>
      <Found found={found} company={company} refs={refs[1]} list={list} />
    </DetailFrame>
  );
}

/* A reference customer: what the customer agent found — what the organisation is and what it does
   with the startup — and where the account was first found. */
export function CustomerDetail({ item, found, company, onClose }) {
  const { refs, list } = numberSources([sourced(item.url), found?.sources]);
  const when = found ? [found.status, found.date].filter((v) => v && !String(found.relationship || "").toLowerCase().includes(String(v).toLowerCase())) : [];
  return (
    <DetailFrame title={item.name} onClose={onClose}>
      {found?.kind && <span className="inv-tag">{KIND[found.kind]}</span>}
      {found?.about && <div className="inv-block"><span className="eyebrow">Who they are</span><p className="inv-text">{finished(found.about)}<Refs nums={refs[1]} list={list} /></p></div>}
      {found?.relationship && (
        <div className="inv-block"><span className="eyebrow">With {company || "the startup"}</span>
          <p className="inv-text">{finished(found.relationship)}{when.length ? <span className="muted"> · {when.join(" · ")}</span> : null}<Refs nums={refs[1]} list={list} /></p></div>
      )}
      {!found && <p className="muted inv-block">A customer of {company || "the startup"} in its research<Refs nums={refs[0]} list={list} />. The customer agent has not found more yet.</p>}
    </DetailFrame>
  );
}
