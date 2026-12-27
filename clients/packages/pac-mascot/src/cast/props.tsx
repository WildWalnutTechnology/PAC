import type { CastState } from "./CastAvatar.tsx";

export function TaskProp({ state }: { state: CastState }) {
  if (state !== "searching" && state !== "computerRunning" && state !== "controllingComputer")
    return null;
  return (
    <svg
      className="pac-cast-overlay"
      viewBox="0 0 160 160"
      aria-hidden="true"
      stroke="#424451"
      strokeWidth="4"
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="#fafafa"
    >
      {state === "searching" ? (
        <g className="pac-cast-lens">
          <path d="m93 127 14 14" strokeWidth="9" />
          <circle cx="80" cy="114" r="18" fill="#d7f2ff" fillOpacity=".82" />
          <path d="M70 112q1-7 9-8" stroke="white" fill="none" />
        </g>
      ) : state === "controllingComputer" ? (
        <path className="pac-cast-pointer" d="m72 110 3 26 7-7 10-2Z" strokeWidth="3" />
      ) : (
        <g stroke="none">
          <rect x="51" y="118" width="58" height="10" rx="5" fill="#474956" />
          <rect className="pac-cast-progress" x="54" y="121" width="52" height="4" rx="2" />
        </g>
      )}
    </svg>
  );
}

export function IdleProps() {
  return (
    <svg
      className="pac-cast-overlay pac-cast-props"
      viewBox="0 0 160 160"
      aria-hidden="true"
      fill="#fafafa"
      stroke="#424451"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <g className="pac-cast-notes" strokeWidth="2.5">
        <path d="M24 32V13l12-3v7l-7 2v13a7 6 0 1 1-5-5Z" />
        <path d="M127 34V15l17-4v17a6 5 0 1 1-4-5v-5l-9 2v14a6 5 0 1 1-4-5Z" />
      </g>
      <g className="pac-cast-mug">
        <path d="M99 120h7c12 0 10 15-1 15h-6" fill="none" strokeWidth="6" />
        <path d="M60 115h42v16q0 13-12 13H72q-12 0-12-13Z" />
        <ellipse cx="81" cy="116" rx="20" ry="5" fill="#935535" stroke="#fafafa" />
        <path d="M76 108q-6-4 0-10m11 10q-6-5 0-12" fill="none" stroke="white" />
      </g>
    </svg>
  );
}
