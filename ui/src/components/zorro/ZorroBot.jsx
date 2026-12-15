import React from "react";

/* Zorro's face. A placeholder drawn in SVG and animated in CSS until the Rive file exists: when it
   does, this component becomes a Rive canvas whose state machine takes the same four moods as
   inputs (idle, thinking, found, none), and nothing that uses it changes. Rive rather than a 3D
   library because the app should not load a renderer to show a mascot.

   Decorative: the panel around it names Zorro and says, in words, what he is doing. */
export const MOODS = ["idle", "thinking", "found", "none"];

export default function ZorroBot({ mood = "idle", size = 56 }) {
  return (
    <svg className={`zorro-bot mood-${MOODS.includes(mood) ? mood : "idle"}`} width={size} height={size}
      viewBox="0 0 80 80" aria-hidden="true" focusable="false">
      <g className="zorro-float">
        <line className="zorro-stroke" x1="40" y1="8" x2="40" y2="17" />
        <circle className="zorro-antenna" cx="40" cy="7" r="4" />
        <rect className="zorro-ear" x="8" y="30" width="6" height="13" rx="3" />
        <rect className="zorro-ear" x="66" y="30" width="6" height="13" rx="3" />
        <g className="zorro-head">
          <rect className="zorro-shell" x="14" y="16" width="52" height="40" rx="14" />
          <rect className="zorro-visor" x="20" y="24" width="40" height="23" rx="10" />
          {/* Shifted toward the pointer by --zorro-look-x/y (set on the floating Zorro); the moods
              animate the groups inside, so looking and scanning never fight over one transform. */}
          <g className="zorro-look">
            <g className="zorro-eyes">
              <ellipse className="zorro-eye" cx="32" cy="35.5" rx="4" ry="5" />
              <ellipse className="zorro-eye" cx="48" cy="35.5" rx="4" ry="5" />
            </g>
            <g className="zorro-happy">
              <path className="zorro-eye-arc" d="M28 37 q4 -6 8 0" />
              <path className="zorro-eye-arc" d="M44 37 q4 -6 8 0" />
            </g>
          </g>
        </g>
        <rect className="zorro-shell" x="27" y="59" width="26" height="15" rx="6" />
        <circle className="zorro-core" cx="40" cy="66.5" r="3" />
      </g>
    </svg>
  );
}
