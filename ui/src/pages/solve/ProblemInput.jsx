import React, { useEffect, useRef } from "react";
import { IxButton, IxTextarea } from "@siemens/ix-react";
import TracxnConnection from "../../components/TracxnConnection.jsx";
import ErrorBox from "../../components/ErrorBox.jsx";

// A problem, a count and a relationship question: the three kinds of thing the box answers.
const EXAMPLES = [
  "Which startups can detect defects on a fast production line?",
  "How many startups work in quantum?",
  "Quantum startups that work with Siemens",
];

/* The page before anything has been asked: one question, one field, a few starting points. The
   data sources used to be explained here in a four-step sidebar before the reviewer had typed a
   word; that now shows where it means something, beside the results each source produced.

   An example is a whole question, so pressing it asks it: filling the box and waiting for a second
   press only made the reviewer find the button. */
export default function ProblemInput({ problem, setProblem, onSubmit, starting, error, autoFocus }) {
  const input = useRef(null);
  useEffect(() => { if (autoFocus) input.current?.focusInput?.(); }, [autoFocus]);
  const ready = problem.trim().length >= 3 && !starting;
  return (
    <section className="solve-start" aria-labelledby="solve-start-title">
      <h2 id="solve-start-title">What would you like to solve?</h2>
      <p className="muted">Describe a problem and the outcome you need, or ask a question about startups — how many work
        on something, which ones work with Siemens. Startups that applied to Siemens show within seconds, then the wider
        market, and you can sharpen the results from there.</p>
      <IxTextarea ref={input} label="Describe your problem" value={problem} maxLength={2000}
        disabled={starting} textareaRows={4} textareaWidth="100%" resizeBehavior="vertical"
        placeholder="We need to reduce unplanned downtime on legacy PLC lines… or: How many startups work in quantum?"
        onValueChange={(e) => setProblem(e.detail ?? "")}
        onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); onSubmit(); } }} />
      <div className="solve-start-submit">
        <span className="muted">Ctrl/⌘ Enter</span>
        <IxButton disabled={!ready} onClick={() => onSubmit()}>{starting ? "Starting…" : "Find startups"}</IxButton>
      </div>
      {error && <ErrorBox message={error} hint="Your problem is kept here. Try again." />}
      <div className="solve-examples" role="group" aria-label="Example questions">
        <span className="muted">Try</span>
        {EXAMPLES.map((text) => (
          <IxButton key={text} variant="secondary" disabled={starting}
            onClick={() => { setProblem(text); onSubmit(text); }}>{text}</IxButton>
        ))}
      </div>
      <TracxnConnection compact returnTo="workspace" />
    </section>
  );
}
