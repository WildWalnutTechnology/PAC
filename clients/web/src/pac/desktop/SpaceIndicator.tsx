import "./pacDesktop.css";

export function SpaceIndicator(props: {
  readonly value: number;
  readonly running: boolean;
  readonly waiting: number;
}) {
  return (
    <span aria-hidden data-pac-space-count={props.running ? "running" : "paused"}>
      {props.value > 99 ? "99+" : props.value}
      {props.waiting > 0 && (
        <span data-pac-space-waiting="">{props.waiting > 9 ? "9+" : props.waiting}</span>
      )}
    </span>
  );
}
