import { appName } from "../../appNames";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  ArrowRightIcon,
  ArrowUpIcon,
  BotIcon,
  CheckIcon,
  HandIcon,
  MousePointer2Icon,
  PlusIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useSidebar } from "~/components/ui/sidebar";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { DesktopGlyph } from "../glyphs";
import "./discoverDemos.css";

const examples = ["pac.paper", "pac.board", "pac.docs"] as const;

function MentionScene({ prompt }: { prompt: string }) {
  return (
    <div data-mention-scene="" aria-hidden="true">
      <div data-demo-menu="">
        {examples.map((id, index) => (
          <div key={id}>
            <DesktopGlyph kind="app" appId={id} size={17} />
            {appName(id)}
            {index === 0 && <CheckIcon size={16} />}
          </div>
        ))}
      </div>
      <div data-demo-composer="">
        <span data-demo-at="">@</span>
        <div data-demo-message="">
          <span>
            <DesktopGlyph kind="app" appId="pac.paper" size={16} />
            {appName(examples[0])}
          </span>
          <span>{prompt}</span>
        </div>
        <PlusIcon size={16} />
        <ArrowUpIcon size={20} />
      </div>
      <MousePointer2Icon data-demo-pointer="" />
    </div>
  );
}

function DrawingScene({ prompt, holding }: { prompt: string; holding: boolean }) {
  return (
    <div data-demo-studio="" aria-hidden="true">
      <div data-demo-bar="">
        <i />
        <i />
        <i />
        <DesktopGlyph kind="app" appId="pac.paper" size={14} />
        {appName(examples[0])}
      </div>
      <div data-demo-chat="">
        <span>{prompt}</span>
        <BotIcon size={14} />
        <i />
        <i />
        <i />
      </div>
      <div data-demo-paper="">
        <svg viewBox="0 0 240 132" fill="none">
          <rect x="71" y="17" width="98" height="98" rx="24" data-demo-tile="" />
          <g strokeLinecap="round" strokeLinejoin="round" strokeWidth="11">
            <path data-demo-stem="" d="M96 40v52 M144 40v52" pathLength="1" />
            <path
              data-demo-wave=""
              d="M96 69C114 35 126 97 144 63"
              pathLength="1"
              data-held={holding || undefined}
            />
          </g>
          <g data-demo-handles="" strokeWidth="1.5">
            <rect x="65" y="11" width="110" height="110" />
            {[65, 175].map((x) =>
              [11, 121].map((y) => (
                <rect key={x + "-" + y} x={x - 3} y={y - 3} width="6" height="6" />
              )),
            )}
          </g>
        </svg>
        {!holding && <MousePointer2Icon data-demo-pointer="" />}
      </div>
    </div>
  );
}

// Keep previously seen demos still when returning from Work or clearing a search.
const played = new Set<"draw" | "mention">();

function DemoCard({ scene, onWorkspace }: { scene: "draw" | "mention"; onWorkspace: () => void }) {
  const drawing = scene === "draw";
  const gt = useGT();
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const card = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(false);
  const [done, setDone] = useState(() => played.has(scene));
  const finished = done || reduced;
  const [holding, setHolding] = useState(false);
  const prompt = gt`Design a logo`;
  const title = drawing
    ? gt`Watch your Agent work and take over anytime`
    : gt`Choose an app with @`;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep the short demo at its first frame until the card scrolls into view.
  useEffect(() => {
    const el = card.current;
    if (!el || finished) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        const inView = (entry?.intersectionRatio ?? 0) >= 0.5;
        if (inView) played.add(scene);
        setVisible(inView);
      },
      { threshold: 0.5 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [finished, scene]);

  return (
    <article ref={card} data-demo-card={scene} aria-label={title}>
      <header>
        <h3>{title}</h3>
        <button type="button" onClick={onWorkspace}>
          {gt`Go to workspace`}
          <ArrowRightIcon size={14} aria-hidden />
        </button>
      </header>
      <div data-demo-stage="">
        <div
          data-demo-film=""
          data-freeze={!visible || undefined}
          data-finished={finished || undefined}
          onAnimationEnd={(event) => {
            if (event.animationName === "pac-demo-pointer") setDone(true);
          }}
        >
          {drawing ? (
            <DrawingScene prompt={prompt} holding={holding} />
          ) : (
            <MentionScene prompt={prompt} />
          )}
        </div>
        {drawing && (
          <button
            type="button"
            data-demo-handoff=""
            aria-pressed={holding}
            onClick={() => {
              setHolding(!holding);
              setDone(true);
            }}
          >
            {holding ? <BotIcon size={14} /> : <HandIcon size={14} />}
            {holding ? gt`Hand back` : gt`Take over`}
          </button>
        )}
      </div>
    </article>
  );
}

export function DiscoverDemos() {
  const router = useRouter();
  const { isMobile, setOpen, setOpenMobile } = useSidebar();
  function goToWorkspace() {
    if (isMobile) setOpenMobile(true);
    else setOpen(true);
    void router.navigate({ to: "/pac/$", params: { _splat: "bots/work" } });
  }

  return (
    <div data-discover-demos="">
      <DemoCard scene="mention" onWorkspace={goToWorkspace} />
      <DemoCard scene="draw" onWorkspace={goToWorkspace} />
    </div>
  );
}
