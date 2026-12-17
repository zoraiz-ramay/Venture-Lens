import React, { useEffect, useRef, useState } from "react";
import Icon from "../../components/Icon.jsx";
import { useZorro } from "../../components/zorro/Zorro.jsx";
import ZorroBot from "../../components/zorro/ZorroBot.jsx";
import { stepTopic } from "../../components/zorro/topics.js";

/* The business as a wheel: the company at the hub, each step's heading on the rim, and the chosen
   step's sentence beside the wheel at reading size. Choosing a step spins the wheel so it sits at
   the pointer facing the text — the motion is what ties the heading to the sentence, and it turns
   five cards of reading into one sentence at a time a reviewer steps through.

   Semantically it is a tab set (WAI-ARIA tabs: arrow keys move between headings, Home/End jump),
   because that is exactly what it is — one panel shown, chosen from a list of labels. Every step's
   sentence keeps its citations; nothing is written for the wheel.

   The citations are the footnote numbers themselves: each one opens its source, and its name is
   the tooltip and the accessible name. A sources line under the wheel used to repeat them; the
   number is enough to trace the sentence, and the line was noise under one sentence at a time. */

const POINTER_DEG = 90;   // 3 o'clock: the side of the wheel that faces the text.

/* The shortest way round to put step `i` of `n` at the pointer, continuing from `current` so the
   wheel never unwinds a full turn to reach a neighbour. */
export function spinTo(current, i, n) {
  const target = POINTER_DEG - (360 / n) * i;
  const delta = ((((target - current) % 360) + 540) % 360) - 180;
  return current + delta;
}

/* A source the run read from a page links to it; one with no page (the application record, say)
   still names itself, so the number is never an orphan. */
function Ref({ n, source }) {
  const label = source?.label || `Source ${n}`;
  return (
    <sup className="biz-ref">
      {source?.url
        ? <a href={source.url} target="_blank" rel="noopener noreferrer" title={label} aria-label={`Source ${n}: ${label}`}>{n}</a>
        : <span title={label}>{n}<span className="sr-only">{`: source, ${label}`}</span></span>}
    </sup>
  );
}

export default function BusinessWheel({ steps, refs, sources, company, icons }) {
  // The chosen step by its id, not its place: a flow that is still filling in adds steps (the ones
  // the research left out, once they are found), and the sentence being read must not change. Until
  // the reader chooses one, the wheel opens on the first step, whichever that turns out to be.
  const [chosenId, setChosenId] = useState(null);
  const [spin, setSpin] = useState(() => spinTo(0, 0, steps.length));
  const tabs = useRef([]);
  const panel = useRef(null);
  const zorro = useZorro();
  const n = steps.length;
  const at = Math.max(0, steps.findIndex((s) => s.id === (chosenId ?? steps[0].id)));
  const step = steps[at];
  // More steps on the rim move every heading: turn the chosen one back to the pointer.
  useEffect(() => { setSpin((s) => spinTo(s, at, n)); }, [n, at]);

  const choose = (i, focus = false) => {
    const next = (i + n) % n;
    setChosenId(steps[next].id);
    if (focus) tabs.current[next]?.focus();
  };
  const onKeyDown = (e) => {
    const move = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (move) { e.preventDefault(); choose(at + move, true); }
    if (e.key === "Home") { e.preventDefault(); choose(0, true); }
    if (e.key === "End") { e.preventDefault(); choose(n - 1, true); }
  };

  return (
    <div className="biz-spin">
      <div className="biz-wheel" style={{ "--biz-spin": `${spin}deg` }}>
        <span className="biz-wheel-pointer" aria-hidden="true" />
        <div className="biz-wheel-ring" role="tablist" aria-label="How this startup works, step by step"
          aria-orientation="vertical" onKeyDown={onKeyDown}>
          {steps.map((s, i) => (
            <button key={s.id} type="button" role="tab" ref={(el) => { tabs.current[i] = el; }}
              id={`biz-tab-${s.id}`} aria-controls="biz-step-panel" aria-selected={i === at}
              tabIndex={i === at ? 0 : -1} className={`biz-node biz-${s.id}`}
              style={{ "--biz-at": `${(360 / n) * i}deg` }} onClick={() => choose(i)}>
              <span className="biz-node-inner">
                <span className="biz-node-icon" aria-hidden="true"><Icon icon={icons[s.id]} size={18} /></span>
                <span className="biz-node-label">{s.label}</span>
              </span>
            </button>
          ))}
        </div>
        {/* Decorative: the company is already the page's heading. */}
        <div className="biz-hub" aria-hidden="true"><span className="biz-hub-name">{company}</span></div>
      </div>

      <div ref={panel} id="biz-step-panel" role="tabpanel" aria-labelledby={`biz-tab-${step.id}`}
        className={`biz-detail biz-${step.id}`} title={step.sources.map((x) => x.quote).join("\n\n").slice(0, 600)}>
        <p className="biz-detail-head">
          <span className="biz-detail-n">{at + 1}<span className="muted"> / {n}</span></span>
          <span className="biz-detail-label">{step.label}</span>
        </p>
        {/* key: a fresh node per step so the sentence fades in rather than swapping in place. */}
        <p key={step.id} className="biz-detail-text">{step.text}
          {refs[at].map((r) => <Ref key={r} n={r} source={sources[r - 1]} />)}</p>
        <div className="biz-detail-foot">
          {/* Where this step sits in the story; choosing is the wheel's job. */}
          <span className="biz-dots" aria-hidden="true">
            {steps.map((s, i) => <span key={s.id} className={`biz-dot biz-${s.id}${i === at ? " on" : ""}`} />)}
          </span>
          {/* Zorro takes the technical questions a sentence raises, with the sentence as context. */}
          {zorro && (
            <button type="button" className="zorro-ask" onClick={() => zorro(stepTopic(step, company), panel.current)}>
              <ZorroBot size={18} />Ask Zorro about this</button>
          )}
        </div>
      </div>
    </div>
  );
}
