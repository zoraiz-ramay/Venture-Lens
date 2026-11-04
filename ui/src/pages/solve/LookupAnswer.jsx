import React from "react";
import { Answer } from "../../components/AssistantDock.jsx";
import { Loading } from "../../components/widgets.jsx";

/* A lookup ("how much has Q.ANT raised?") answered through the assistant's own path — Tracxn,
   then the model's web search — and shown the way the assistant shows any answer: its source
   labelled, its evidence listed. A follow-up is a new question in the box at the top. */
export default function LookupAnswer({ result, running }) {
  const a = result?.answer;
  return (
    <section className="solve-group" aria-labelledby="solve-lookup-title">
      <h2 id="solve-lookup-title">Answer</h2>
      {running && <Loading text="Looking it up…" />}
      {!running && !a?.answer && <p className="muted solve-empty">No answer came back for this question.</p>}
      {a?.answer && (
        <div className="solve-ask-thread">
          <Answer m={{ text: a.answer, evidence: a.evidence, source: a.source, provider: a.provider, note: a.note }} />
        </div>
      )}
    </section>
  );
}
