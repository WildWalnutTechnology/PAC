// oxlint-disable shadcn/no-unknown-classes -- Factory uses scoped classes defined in factory.css.
import { useGT } from "gt-react";
import type { FactoryAssignee, FactoryItem } from "./FactoryBoard";
import { inFlight } from "./factory.logic";
import { Face, toneOf, useConnectionLabel } from "./FactoryCard";

/** Who works here, and the card each one is on. Choosing somebody filters the board. */
export function FactoryCrew({
  people,
  tasks,
  selected,
  toggle,
}: {
  people: readonly FactoryAssignee[];
  tasks: readonly FactoryItem[];
  selected: readonly string[];
  toggle: (id: string) => void;
}) {
  const gt = useGT();
  const connectionLabel = useConnectionLabel();
  const crew = people
    .map((person) => ({
      person,
      open: tasks.filter((task) => task.owner === person.id && task.state !== 3),
    }))
    // A computer can have many Bots. Show one here only once it owns an open card.
    .filter(
      ({ person, open }) =>
        open.length ||
        selected.includes(person.id) ||
        (person.kind !== "bot" && person.ready !== false),
    );
  return (
    <div className="fac-crew" role="group" aria-label={gt`成员`} data-pac-scroll-viewport="">
      {crew.map(({ person, open }) => {
        const connections = open.map((task) => (task.id === null ? task.connection : undefined));
        const lost = connections.find(Boolean);
        const working = open.filter((task, i) => !connections[i] && inFlight(task.run));
        // Several sessions can run at once. One that needs a person comes first.
        const current = working.find((task) => task.run?.phase === "waiting") ?? working[0];
        const waiting = current?.run?.phase === "waiting";
        const note = waiting
          ? gt`等你处理`
          : current
            ? current.id === null
              ? gt`执行中`
              : "PAC-" + current.id
            : lost
              ? connectionLabel(lost)
              : person.ready === false
                ? person.status
                : open.some((task) => task.run?.phase === "queued")
                  ? gt`排队中`
                  : person.kind || !open.length
                    ? gt`空闲`
                    : gt`${{ count: open.length }} 个待办`;
        return (
          <button
            type="button"
            className="fac-mate"
            key={person.id}
            data-state={waiting ? "waiting" : current ? "running" : undefined}
            aria-label={person.name}
            aria-description={note}
            aria-pressed={selected.includes(person.id)}
            style={toneOf(person)}
            onClick={() => toggle(person.id)}
          >
            <Face person={person} phase={current?.run?.phase} size={28} />
            <span className="fac-name">
              <span>{person.name}</span>
              <small>{note}</small>
            </span>
          </button>
        );
      })}
    </div>
  );
}
