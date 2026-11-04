import React, { useEffect, useState } from "react";
import { IxButton } from "@siemens/ix-react";
import TracxnConnection from "../../components/TracxnConnection.jsx";
import ErrorBox from "../../components/ErrorBox.jsx";
import { Loading } from "../../components/widgets.jsx";
import ResultTable from "./ResultTable.jsx";
import { scopeNote } from "./answerData.js";

/* The wider market: the companies Tracxn returned, in the same table as Siemens' records. Tracxn
   knows nothing about Siemens, so a market company has no relationship until it is checked: the
   verifier searches the web for up to ten of them at a time (POST /verify) and keeps only links
   with a source. Until then the table says "—", not "none". */

const MAX_VERIFY = 10;
const FIRST = 5;
const STATUS_TEXT = {
  not_connected: "Tracxn is not connected, so there is no market-wide figure or company list.",
  unavailable: "Tracxn could not be reached, so there is no market-wide figure this time.",
  empty: "Tracxn found no companies for this question.",
  no_total: "Tracxn returned companies but no total, so none is shown.",
};

function useSeconds(running) {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!running) return undefined;
    setN(0);
    const t = setInterval(() => setN((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, [running]);
  return n;
}

export default function MarketReport({ market, companies, done, elapsed, topic, selected, onToggle, details, onDetails,
  onVerify, verifying, verifyError, canVerify }) {
  const seconds = useSeconds(verifying);
  // Five rows first: the market list is context for the count, and eleven rows of a company name
  // and a dash bury the table above it. Checked or selected companies always show.
  const [all, setAll] = useState(false);
  const picked = companies.filter((c) => selected.includes(c.id)).map((c) => c.id);
  const ids = (picked.length ? picked : companies.map((c) => c.id)).slice(0, MAX_VERIFY);
  const note = scopeNote(market);
  const verified = market?.verified;
  return (
    <section className="viz-section" aria-labelledby="solve-market-title">
      <div className="viz-section-head">
        <h2 id="solve-market-title">The wider market</h2>
        {done && typeof market?.total === "number" && (
          <span className="muted">Tracxn's figure{topic ? ` for ${topic}` : ""}: <strong>{market.total.toLocaleString("en-GB")}</strong>
            {note ? `, ${note}` : ""}</span>
        )}
      </div>
      {!done && <Loading text={`Asking Tracxn for the market… ${elapsed}s`} />}
      {done && !market && <p className="muted solve-empty">No market search was made for this question.</p>}
      {done && market && STATUS_TEXT[market.status] && <p className="muted solve-empty">{STATUS_TEXT[market.status]}</p>}
      {done && market?.status === "not_connected" && <TracxnConnection compact returnTo="workspace" />}
      {done && companies.length > 0 && (<>
        <div className="viz-toolbar">
          <IxButton variant="secondary" disabled={!canVerify || verifying} onClick={() => onVerify(ids)}>
            {picked.length ? `Check Siemens relationships of ${ids.length} selected` : `Check Siemens relationships (up to ${MAX_VERIFY})`}
          </IxButton>
          {verified && !verifying && (
            <span role="status"><strong>{verified.with_relationship} of {verified.checked}</strong> checked have a sourced Siemens relationship
              {verified.failed ? ` · ${verified.failed} could not be checked` : ""}</span>
          )}
          {!verified && !verifying && <span className="muted">Searches the web for a sourced link to Siemens; nothing unsourced is kept.</span>}
        </div>
        {verifying && <Loading text={`Checking ${ids.length} companies for a Siemens relationship… ${seconds}s`} />}
        {verifyError && <ErrorBox message={verifyError} hint="The table shows what was known before the check." />}
        <ResultTable label="Companies Tracxn returned" quoteHeader="What it does"
          rows={all ? companies : companies.filter((c, i) => i < FIRST || selected.includes(c.id) || c.relationships?.length)}
          selected={selected} onToggle={onToggle} details={details} onDetails={onDetails} />
        {!all && companies.length > FIRST && (
          <IxButton variant="tertiary" onClick={() => setAll(true)}>Show all {companies.length} companies</IxButton>
        )}
      </>)}
    </section>
  );
}
