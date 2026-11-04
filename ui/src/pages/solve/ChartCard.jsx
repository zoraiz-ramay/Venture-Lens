import React from "react";

/* One chart's card: its title as the figure's name, and a text summary of every value as its
   description, so a screen reader gets the numbers without the picture. */
export default function ChartCard({ id, title, summary, children, note }) {
  return (
    <figure className="viz-card" aria-labelledby={`${id}-title`} aria-describedby={`${id}-sum`}>
      <figcaption id={`${id}-title`} className="viz-card-title">{title}</figcaption>
      <p id={`${id}-sum`} className="sr-only">{summary}</p>
      {children}
      {note && <p className="muted viz-note">{note}</p>}
    </figure>
  );
}

