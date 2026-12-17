import React, { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { IxModal, IxModalContent, IxModalHeader } from "@siemens/ix-react";
import Section from "./Section.jsx";
import FitProgress, { useSiemensFit } from "./FitProgress.jsx";
import FitComparison from "./scoring/FitComparison.jsx";
import { FitCard } from "./scoring/ScoreCards.jsx";

/* Siemens Fit on the Profile view, first in its top row, left of the figures: Scoring & Fit's own
   card (the best route's 0–100 ring over one bar per route), stacked to fit the narrow box, opening
   the full route comparison in a popup.
   The routes are alternatives, not parts of a whole, so each keeps its own 0–100 figure; a donut of
   percentages was tried and read as confusing.

   A basic search returns without it and it is assessed afterwards, into the same run
   (core/pipeline.assess_fit): until it lands the box is a progress ring with the steps under way
   (FitProgress.jsx), and the card replaces it in place. `basic` says the run on the page is a basic
   search's, which a streaming partial cannot say for itself; `onRun` receives the run once it holds
   its assessment. A run that has none and nothing to assess says so rather than drawing three empty
   routes. */
export default function ProfileFit({ res: given, basic = given.depth === "basic", onRun }) {
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState(false);
  const modal = useRef(null);
  useEffect(() => { if (open) modal.current?.showModal?.(); }, [open]);
  // Only a stored, shared run has an assessment to wait for (a private run's id is negative, and
  // its Siemens Fit is assessed with it).
  const runId = !given.streaming && given.run_id > 0 ? given.run_id : null;
  const owed = basic && !given.assessment;
  const [fit, retry] = useSiemensFit(owed ? runId : null, onRun);
  // The run as assessed, until the page hands it back as `res` itself.
  const res = fit.run && fit.run.run_id === given.run_id && !given.assessment ? fit.run : given;

  if (owed && !res.assessment && fit.status !== "none" && (given.streaming || runId != null)) {
    return <div className="profile-fit"><FitProgress res={given} reported={fit.reported} error={fit.error} onRetry={retry} /></div>;
  }
  if (!res.assessment && !res.streaming) {
    return (
      <Section id="profile-siemens-fit" className="panel profile-fit">
        <h3>Siemens Fit</h3>
        <p className="muted" role="status">Not assessed on this run. Refresh data to assess it.</p>
      </Section>
    );
  }
  // As in Scoring & Fit, closing takes the route the popup explored (`?pillar=`) out of the address,
  // or it would reopen as a shared link on the next visit to Scoring & Fit.
  const close = () => {
    setOpen(false);
    if (params.has("pillar")) {
      setParams((old) => { const next = new URLSearchParams(old); next.delete("pillar"); return next; }, { replace: true });
    }
    requestAnimationFrame(() => document.querySelector("#profile-siemens-fit .score-card-open")?.focus());
  };
  return (
    <div className="profile-fit">
      <FitCard res={res} id="profile-siemens-fit" routeAbove onOpen={() => setOpen(true)} />
      {open && (
        <IxModal ref={modal} size="full-width" closeOnBackdropClick className="score-dialog"
          onDialogClose={close} onDialogDismiss={close}>
          <IxModalHeader>Siemens Fit</IxModalHeader>
          <IxModalContent><FitComparison res={res} inDialog /></IxModalContent>
        </IxModal>
      )}
    </div>
  );
}
