import React, { useState } from "react";
import { IxButton } from "@siemens/ix-react";
import ErrorBox from "../../components/ErrorBox.jsx";
import { Loading } from "../../components/widgets.jsx";

/* Narrow an answer in words ("only Germany, founded after 2018"). The server reads the words into
   the plan's own filters and applies them in code to the records it already holds — nothing is
   searched again — then recounts. What it did is said above the box, with the way back. */
export default function NarrowBox({ narrowed, total, onNarrow, narrowing, error, ready }) {
  const [text, setText] = useState("");
  const send = () => {
    const t = text.trim();
    if (t.length < 2 || narrowing) return;
    onNarrow({ text: t });
    setText("");
  };
  return (
    <section className="solve-ask" aria-labelledby="solve-narrow-title">
      <h2 id="solve-narrow-title">Narrow these results</h2>
      {narrowed && (
        <div className="solve-refined" role="status">
          <span>Showing {total} of {narrowed.before}{narrowed.text ? ` — ${narrowed.text}` : ""}</span>
          <IxButton variant="secondary" disabled={narrowing} onClick={() => onNarrow({})}>Show all</IxButton>
        </div>
      )}
      {!ready && <p className="muted">You can narrow the results once the answer has finished.</p>}
      <form className="solve-ask-form" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <input className="input" value={text} onChange={(e) => setText(e.target.value)} maxLength={500}
          disabled={!ready || narrowing} aria-label="Narrow these results"
          placeholder="Narrow these results… e.g. only Germany, founded after 2018" />
        <IxButton disabled={!ready || narrowing || text.trim().length < 2} onClick={send}>
          {narrowing ? "Narrowing…" : "Narrow"}</IxButton>
      </form>
      {narrowing && <Loading text="Recounting…" />}
      {error && <ErrorBox message={error} hint="The results above are from before this change." />}
    </section>
  );
}
