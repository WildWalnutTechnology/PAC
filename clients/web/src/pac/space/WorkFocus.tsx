import {
  isWorkPlaceholder,
  type SessionWork,
  type WorkCorrection,
  type WorkDependency,
} from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { ChevronRightIcon, LockKeyholeIcon, PencilIcon, XIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import type { SpaceEvent, SpaceNode } from "./spaceOverview.types";
import type { WorkSnapshot } from "./spaceWorkTree.logic";
import { contentKey, topicRibbons, workResults, type workTopics } from "./workTopics";
import "./workFocus.css";

type Topics = ReturnType<typeof workTopics>;
type Correct = (patch: WorkCorrection) => Promise<void>;
type Work = WorkSnapshot["work"][number];

function EditWork({
  session,
  topics,
  correct,
  close,
}: {
  session: SessionWork;
  topics: Topics;
  correct: Correct;
  close: () => void;
}) {
  const gt = useGT();
  const suggestions = useId();
  const [topic, setTopic] = useState(session.topic);
  const [initial] = useState(session);
  const [links, setLinks] = useState(initial.dependencies);
  const [upstream, setUpstream] = useState("");
  const [evidence, setEvidence] = useState("");
  const [kind, setKind] = useState<WorkDependency["kind"]>("uses");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const choices = [...topics.visible.values()].filter(
    (n) =>
      !n.subagent &&
      n.threadId &&
      n.threadId !== session.threadId &&
      !links.some((l) => l.upstream === n.threadId),
  );
  async function save(patch: Omit<WorkCorrection, "threadId">) {
    setBusy(true);
    setError(false);
    try {
      await correct({ threadId: session.threadId, ...patch });
      close();
    } catch {
      setBusy(false);
      setError(true);
    }
  }
  return (
    <form
      data-topic-form=""
      onSubmit={(e) => {
        e.preventDefault();
        const next = upstream ? [...links, { upstream, evidence: evidence.trim(), kind }] : links;
        void save({
          ...(topic.trim() !== initial.topic && { topic: topic.trim() || null }),
          ...(next !== initial.dependencies && { dependencies: next }),
        });
      }}
    >
      <label>
        {gt`Work topic`}
        <Input
          value={topic}
          onChange={(e) => setTopic(e.target.value)}
          maxLength={48}
          list={suggestions}
          placeholder={gt`Uncategorized`}
        />
      </label>
      <datalist id={suggestions}>
        {[...topics.topics.keys()].filter(Boolean).map((t) => (
          <option key={t} value={t} />
        ))}
      </datalist>
      {links
        .filter((l) => !topics.visible.get("session:" + l.upstream)?.subagent)
        .map((l) => (
          <div className="flex items-center gap-2" key={l.upstream}>
            <span className="min-w-0 flex-1 truncate">
              {topics.visible.get("session:" + l.upstream)?.label} · {l.evidence}
            </span>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Remove`}
              type="button"
              onClick={() => setLinks(links.filter((item) => item !== l))}
            >
              <XIcon />
            </Button>
          </div>
        ))}
      <select
        aria-label={gt`Upstream session`}
        value={upstream}
        onChange={(e) => setUpstream(e.target.value)}
      >
        <option value="">{gt`Upstream session`}</option>
        {choices.map((n) => (
          <option key={n.id} value={n.threadId}>
            {n.label} · {n.threadId?.slice(-6)}
          </option>
        ))}
      </select>
      {upstream && (
        <>
          <select
            aria-label={gt`Relationship`}
            value={kind}
            onChange={(e) => setKind(e.target.value as WorkDependency["kind"])}
          >
            <option value="uses">{gt`Uses output`}</option>
            <option value="depends">{gt`Depends on`}</option>
            <option value="handoff">{gt`Handoff`}</option>
          </select>
          <Input
            value={evidence}
            onChange={(e) => setEvidence(e.target.value)}
            placeholder={gt`Evidence`}
            aria-label={gt`Evidence`}
            maxLength={180}
            required
          />
        </>
      )}
      {error && <p role="alert">{gt`Could not save changes`}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {(session.topicLocked || session.linksLocked) && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void save({ topic: null, dependencies: null })}
          >{gt`Restore automatic grouping`}</Button>
        )}
        <Button
          className="ml-auto"
          type="button"
          size="sm"
          variant="ghost"
          onClick={close}
        >{gt`Cancel`}</Button>
        <Button
          type="submit"
          size="sm"
          disabled={
            busy ||
            (topic.trim() === initial.topic && links === initial.dependencies && !upstream) ||
            (!!upstream && !evidence.trim())
          }
        >{gt`Save`}</Button>
      </div>
    </form>
  );
}

/** A single output may have multiple contributing sessions. */
export function ProjectRelationships({
  topics,
  work,
  select,
  route,
  trace,
  focus,
  targets,
  pinned,
  multiple,
  correct,
  fileButton,
}: {
  topics: Topics;
  work: Work[];
  select: (id: string) => void;
  route: (id: string) => string;
  trace: (id: string | null) => void;
  focus: string | undefined;
  targets: ReadonlySet<string>;
  pinned: ReadonlySet<string>;
  multiple: boolean;
  correct: Correct | undefined;
  fileButton: (file: SpaceNode, event?: SpaceEvent) => ReactNode;
}) {
  const gt = useGT();
  const [editing, setEditing] = useState<string | null>(null);
  const result = workResults(work, topics);
  const preview = (id: string) => ({
    onPointerEnter: () => trace(id),
    onPointerLeave: () => trace(null),
    onFocus: () => trace(id),
    onBlur: () => trace(null),
  });
  // In comparison mode the label selects the group. The disclosure arrow
  // still toggles the section, and the count has its own selection button.
  function selectLabel(id: string) {
    if (!multiple) return;
    return (event: React.MouseEvent<HTMLElement>) => {
      if ((event.target as Element).closest("button,svg")) return;
      event.preventDefault();
      select(id);
    };
  }
  function destination(n: SpaceNode, heading: string) {
    const { producers, contributors, outcomes, children, outputs } = result(n);
    const ids = new Set(producers.map((p) => p.id));
    const sources = new Set<string>();
    for (const source of producers) {
      for (const link of topics.related.get(source.id) ?? []) {
        if (link.incoming && !ids.has(link.node.id)) sources.add(route(link.node.id));
      }
    }
    if (!sources.size || producers.length > 1) for (const p of producers) sources.add(route(p.id));
    for (const child of contributors) {
      sources.add(route(child.id));
      for (const link of topics.related.get(child.id) ?? []) {
        if (link.incoming) sources.add(route(link.node.id));
      }
    }
    const selected = !!focus && topics.contentId(focus) === n.id;
    const chosen = producers.find((producer) => pinned.has(producer.id));
    const id = chosen?.id ?? (focus && ids.has(focus) ? focus : n.id);
    const info = topics.assignments.get(id);
    const showLabel = !isWorkPlaceholder(n.label) && contentKey(n.label) !== contentKey(heading);
    const hasContent = !!(outcomes.length || children.length || outputs.length);
    const endpoint = {
      "data-work-owners": JSON.stringify([...sources]),
      "data-work-target": n.id,
      "data-lit": targets.has(n.id) || undefined,
      "aria-current": selected,
    };
    // A result with no body shares the topic heading, without an empty disclosure.
    if (!showLabel && !hasContent) return { titleTarget: endpoint, content: null };
    const target = { ...endpoint, ...preview(n.id) };
    const body = (
      <div data-content-body="" {...(!showLabel && target)}>
        {[...outcomes, ...children].map((text) => (
          <button
            key={text}
            type="button"
            data-content-text=""
            aria-pressed={!!chosen}
            onClick={() => select(id)}
            {...preview(n.id)}
          >
            {text}
          </button>
        ))}
        {outputs.length > 0 && (
          <div data-result-files="" {...preview(n.id)}>
            {outputs.map(({ file, event }) => fileButton(file, event))}
          </div>
        )}
      </div>
    );
    const content = (
      <div data-project-destination={n.id} key={n.id}>
        {showLabel ? (
          hasContent ? (
            <details open data-result-section="">
              <summary {...target} onClick={selectLabel(id)}>
                <ChevronRightIcon size={14} />
                <strong>{n.label}</strong>
              </summary>
              {body}
            </details>
          ) : (
            <button
              type="button"
              {...target}
              aria-pressed={pinned.has(id)}
              onClick={() => select(id)}
            >
              <strong>{n.label}</strong>
            </button>
          )
        ) : (
          body
        )}
        {info && correct && selected && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            data-edit-topic=""
            aria-label={gt`Edit work topic and dependencies`}
            aria-expanded={editing === id}
            onClick={() => setEditing(editing === id ? null : id)}
          >
            {info.topicLocked || info.linksLocked ? <LockKeyholeIcon /> : <PencilIcon />}
          </Button>
        )}
        {info && correct && editing === id && selected && (
          <EditWork
            key={id}
            session={info}
            topics={topics}
            correct={correct}
            close={() => setEditing(null)}
          />
        )}
      </div>
    );
    return { content, titleTarget: undefined };
  }
  return (
    <div data-project-relationships="">
      {[...topics.topics].map(([name, group], index) => {
        const id = "topic:" + name;
        const label = name || gt`Uncategorized`;
        const rows = group
          .filter((n) => topics.members.get(n.id)?.[0] === n)
          .map((n) => destination(n, name));
        const contents = rows.map((row) => row.content).filter(Boolean);
        const titleTarget = rows.find((row) => row.titleTarget)?.titleTarget;
        const title = <span {...titleTarget}>{label}</span>;
        const port = (
          <i
            aria-hidden
            data-topic-port={id}
            data-ribbons={JSON.stringify(topicRibbons(group, topics, route))}
          />
        );
        const attrs = {
          "data-topic-label": "",
          "data-work-target": id,
          "data-work-owners": JSON.stringify([...new Set(group.map((n) => route(n.id)))]),
          "data-lit": targets.has(id) || undefined,
          "aria-current": focus === id,
          ...preview(id),
        };
        return (
          <section key={name} data-work-topic={index % 4}>
            {contents.length ? (
              <details open data-content-section="">
                <summary {...attrs} onClick={selectLabel(id)}>
                  {port}
                  <ChevronRightIcon size={14} />
                  {title}
                  <button
                    type="button"
                    data-topic-count=""
                    aria-pressed={pinned.has(id)}
                    aria-label={label + " · " + group.length}
                    onClick={(e) => {
                      e.preventDefault();
                      select(id);
                    }}
                  >
                    {group.length}
                  </button>
                </summary>
                <div data-content-items="">{contents}</div>
              </details>
            ) : (
              <button
                type="button"
                {...attrs}
                aria-pressed={pinned.has(id)}
                onClick={() => select(id)}
              >
                {port}
                {title}
                <small data-topic-count="">{group.length}</small>
              </button>
            )}
          </section>
        );
      })}
      {!topics.topics.size && <p>{gt`No dated work records yet.`}</p>}
    </div>
  );
}
