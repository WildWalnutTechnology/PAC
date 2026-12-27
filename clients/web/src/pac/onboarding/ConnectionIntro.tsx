import { useGT } from "gt-react";

import { ConnectionParticles } from "./ConnectionParticles";
import "./connectionIntro.css";

const steps = ["network", "secure", "sync"] as const;
export type ConnectionStep = (typeof steps)[number];

function ConnectionSteps({ step }: { readonly step: ConnectionStep }) {
  const gt = useGT();
  const current = steps.indexOf(step);
  const labels = {
    network: step === "network" ? gt`Network` : gt`Network ready`,
    secure: step === "secure" ? gt`Connecting securely` : gt`Secure connection`,
    sync: step === "sync" ? gt`Syncing data` : gt`Sync data`,
  };
  return (
    <ol data-pac-connection-steps="" aria-label={gt`Connection steps`}>
      {steps.map((key, index) => (
        <li
          key={key}
          aria-current={key === step ? "step" : undefined}
          data-step={key}
          data-state={index < current ? "done" : index === current ? "current" : "waiting"}
        >
          {labels[key]}
        </li>
      ))}
    </ol>
  );
}

export function ConnectionIntro(props: {
  readonly name: string;
  readonly targetOs: string | null | undefined;
  readonly step: ConnectionStep;
  readonly paused?: boolean;
  readonly status?: string | undefined;
}) {
  const gt = useGT();
  return (
    <div data-pac-connection-intro="">
      <ConnectionParticles targetOs={props.targetOs} step={props.step} paused={!!props.paused} />
      <h1 className="font-semibold tracking-tight">
        {props.paused ? props.name : gt`Connecting to ${{ name: props.name }}`}
      </h1>
      <div role="status" data-pac-particle-label="">
        {props.status ??
          (props.step === "sync"
            ? gt`Syncing data`
            : props.step === "secure"
              ? gt`Connecting securely`
              : gt`Preparing the connection`)}
      </div>
      {!props.paused && (
        <div className="sr-only">
          <ConnectionSteps step={props.step} />
        </div>
      )}
    </div>
  );
}
