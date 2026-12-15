import React, { useCallback, useEffect, useState } from "react";
import { sectionLabel } from "./sections.js";

/* One addressable section of the profile.
 *
 * The id is the rail's link target and the scroll-spy's handle, and `.profile-section`'s
 * `scroll-margin-top` (styles.css) is what keeps the heading clear of the sticky header when the
 * browser scrolls here. Every view builds from this one component, so a section cannot exist
 * without being reachable.
 *
 * The accessible name comes from the registry, not from a prop: a <section> is a landmark, and six
 * unnamed landmarks in a row are read out as "region, region, region". Taking the name from the
 * same list the rail reads means the entry and its destination cannot be spelled differently.
 *
 * `collapsible` puts the body behind its heading. The Profile view keeps what a reviewer reads on
 * every company open and folds the reference material, so the page answers "should Siemens care"
 * before it runs out of screen. A folded section is still a destination: following a link to it —
 * the rail, a shared `#anchor` — opens it, or the reader would land on a heading with nothing under it.
 */
function useOpensOnLink(id, enabled, open) {
  useEffect(() => {
    if (!enabled) return undefined;
    if (window.location.hash === `#${id}`) open();
    const onClick = (e) => {
      if (e.target.closest?.(`a[href="#${CSS.escape(id)}"]`)) open();
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [id, enabled, open]);
}

export default function Section({ id, children, className = "panel", bare = false,
  collapsible = false, defaultOpen = false, title = "" }) {
  const [open, setOpen] = useState(defaultOpen);
  const openIt = useCallback(() => setOpen(true), []);
  useOpensOnLink(id, collapsible && !bare, openIt);
  // Inside a dialog (Scoring & Fit's score popups) the panel is not a place on the page: the box it
  // opened from keeps the id, the rail entry and the landmark, and the dialog names itself.
  if (bare) return <div className="dialog-panel">{children}</div>;
  if (collapsible) {
    return (
      <section id={id} className={`profile-section ${className} section-fold`} aria-label={sectionLabel(id)}>
        <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
          <summary><h3>{title || sectionLabel(id)}</h3></summary>
          {children}
        </details>
      </section>
    );
  }
  return (
    <section id={id} className={`profile-section ${className}`} aria-label={sectionLabel(id)}>
      {children}
    </section>
  );
}
