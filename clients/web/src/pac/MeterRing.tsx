export function MeterRing({
  value,
  kind,
}: {
  readonly value: number | undefined;
  readonly kind: string;
}) {
  return (
    <svg
      viewBox="0 0 68 68"
      aria-hidden="true"
      className="size-full -rotate-90"
      fill="none"
      strokeWidth="3.5"
      data-meter={kind}
    >
      <circle cx="34" cy="34" r="31.5" stroke="currentColor" opacity=".09" />
      {value !== undefined && value > 0 && (
        <circle
          cx="34"
          cy="34"
          r="31.5"
          stroke="var(--meter-ink)"
          pathLength="100"
          strokeLinecap="round"
          strokeDasharray={`${value} 100`}
        />
      )}
    </svg>
  );
}
