import React, { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { IxModal, IxModalContent, IxModalHeader } from "@siemens/ix-react";
import Section from "./Section.jsx";
import FitComparison from "./scoring/FitComparison.jsx";
import { FitCard } from "./scoring/ScoreCards.jsx";

/* Siemens Fit on the Profile view, first in its top row, left of the figures: Scoring & Fit's own
   card (the best route's 0–100 ring over one bar per route), stacked to fit the narrow box, opening
   the full route comparison in a popup. A basic search assesses it too (core/pipeline.py).
   The routes are alternatives, not parts of a whole, so each keeps its own 0–100 figure; a donut of
   percentages was tried and read as confusing. A run stored before basic searches assessed it has no
   assessment, and says so rather than drawing three empty routes. */
export default function ProfileFit({ res }) {
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState(false);
  const modal = useRef(null);
  useEffect(() => { if (open) modal.current?.showModal?.(); }, [open]);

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
