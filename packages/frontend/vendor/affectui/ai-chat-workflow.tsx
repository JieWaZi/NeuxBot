"use client";

// affectUI AI Chat / Workflow Builder — sample canvas excerpt.
// The host supplies translated copy. The chat, logs, controls and live run
// are intentionally outside this non-interactive illustration.
// See THIRD_PARTY_NOTICES.md.
import { Check, Clock3, Code, LoaderCircle } from "lucide-react";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

const STEPS = [
  {
    id: "trigger",
    group: "ingest",
    mark: "clock",
    sub: "triggerApp",
    items: "item",
    took: "8ms",
  },
  {
    id: "read",
    group: "ingest",
    mark: "sheets",
    sub: "Google Sheets",
    items: "threeItems",
    took: "412ms",
  },
  {
    id: "write",
    group: "generate",
    mark: "agent",
    sub: "Sonnet 5.5",
    items: "twoItems",
    took: "2.1s",
  },
  {
    id: "check",
    group: "generate",
    mark: "code",
    sub: "checkApp",
    items: "twoItems",
    took: "6ms",
  },
  {
    id: "save",
    group: "schedule",
    mark: "sheets",
    sub: "Google Sheets",
    items: "twoItems",
    took: "384ms",
  },
  {
    id: "review",
    group: "reviewGroup",
    mark: "slack",
    sub: "Slack",
    items: "twoItems",
    took: "236ms",
  },
  {
    id: "ask",
    group: "followup",
    mark: "gmail",
    sub: "Gmail",
    items: "item",
    took: "190ms",
  },
] as const;
type WfStep = (typeof STEPS)[number];
type Id = WfStep["id"];
type State = "hidden" | "idle" | "running" | "done" | "skipped";
const GROUPS = {
  ingest: "blue",
  followup: "pink",
  generate: "violet",
  schedule: "green",
  reviewGroup: "amber",
};
const EDGES = [
  { from: "trigger", to: "read", count: "item" },
  { from: "read", to: "write", branch: "withBrief", count: "hasBrief" },
  { from: "read", to: "ask", branch: "withoutBrief", count: "needsBrief" },
  { from: "write", to: "check", count: "twoItems" },
  { from: "check", to: "save", branch: "passed", count: "checksPassed" },
  { from: "check", to: "review", branch: "failed" },
] as const;
type Link = (typeof EDGES)[number];
type SampleLabel =
  | Id
  | `${Id}Task`
  | keyof typeof GROUPS
  | "triggerApp"
  | "checkApp"
  | WfStep["items"]
  | Extract<Link, { branch: string }>["branch"]
  | Extract<Link, { count: string }>["count"]
  | "running"
  | "idle"
  | "skipped";
export type WorkflowDemoProps = {
  motion: "playing" | "paused" | "still";
  label: (key: SampleLabel) => string;
};

export const MOVE_MS = 1050;
export const GLOW_MS = 2100;

// Build the original seven steps, then play the successful sample run.
// Both branches of Read start together. The check skips the review branch.
function sampleBeats() {
  const states = Object.fromEntries(
    STEPS.map(({ id }) => [id, "hidden"]),
  ) as Record<Id, State>;
  const beats: {
    phase: string;
    ms: number;
    states: Record<Id, State>;
  }[] = [];
  const show = (
    phase: string,
    ms: number,
    changes: Partial<Record<Id, State>> = {},
  ) => {
    Object.assign(states, changes);
    beats.push({ phase, ms, states: { ...states } });
  };
  show("typing", 1560);
  show("sent", 320);
  for (const { id } of STEPS) show("build", 140, { [id]: "idle" });
  show("run", 260, { trigger: "running" });
  show("run", 460, { trigger: "done", read: "running" });
  show("run", 510, { read: "done", write: "running", ask: "running" });
  show("run", 640, { ask: "done" });
  show("run", 320, { write: "done", check: "running" });
  show("run", 540, { check: "done", save: "running", review: "skipped" });
  show("done", 560, { save: "done" });
  show("move", MOVE_MS);
  show("land", GLOW_MS);
  show("ready", 0);
  return beats;
}
const beats = sampleBeats();
const moveIndex = beats.findIndex((beat) => beat.phase === "move");

// Pause the schedule on the same visibility changes as the CSS animations.
// A new list of offsets starts a new beat, even for consecutive equal delays.
export function useDemoSchedule(
  playing: boolean,
  offsets: readonly number[],
  onTick: (index: number) => void,
) {
  const clock = useRef({ elapsed: 0, next: 0 });
  const tick = useEffectEvent(onTick);
  useEffect(() => {
    clock.current = { elapsed: 0, next: 0 };
  }, [offsets]);
  useEffect(() => {
    const current = clock.current;
    if (!playing || current.next >= offsets.length) return;
    const start = performance.now();
    const first = current.next;
    const timers = offsets.slice(first).map((at, i) =>
      window.setTimeout(
        () => {
          current.next = first + i + 1;
          tick(first + i);
        },
        Math.max(0, at - current.elapsed),
      ),
    );
    return () => {
      current.elapsed += performance.now() - start;
      timers.forEach((timer) => window.clearTimeout(timer));
    };
  }, [playing, offsets]);
}

export function useWorkflowDemo(motion: WorkflowDemoProps["motion"]) {
  const [index, setIndex] = useState(0);
  const beat = motion === "still" ? beats.at(-1) : beats[index];
  const skip = useCallback(() => setIndex((i) => Math.max(i, moveIndex)), []);
  const offsets = useMemo(() => (beat?.ms ? [beat.ms] : []), [beat]);
  useDemoSchedule(motion === "playing", offsets, () => {
    setIndex((i) => (i === index ? i + 1 : i));
  });
  return { beat, skip, canSkip: motion === "playing" && index < moveIndex };
}

/** Twinkle order – a diagonal wave, as in Thinking State */
const WAVE = [0, 120, 240, 120, 240, 360, 240, 360, 480];
/** An agent's own 3×3 pattern, mirrored left to right, from its id – never fewer than five squares */
const pattern = (id: string) => {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  for (let k = 0; k < 64; k++) {
    const bits = (h >> (k % 26)) & 63;
    const cells = [0, 1, 2].flatMap((r) => {
      const a = (bits >> (r * 2)) & 1;
      const b = (bits >> (r * 2 + 1)) & 1;
      return [a, b, a];
    });
    if (cells.filter(Boolean).length >= 5) return cells;
    h = (h * 1103515245 + 12345) >>> 0;
  }
  return [1, 0, 1, 0, 1, 0, 1, 0, 1];
};
/** affectUI's agent icon, as in Collaboration Stream – it twinkles while the agent writes */
function AgentMark({ id, busy }: { id: string; busy?: boolean }) {
  return (
    <span
      className="ui-caw-agent-mark"
      data-busy={busy || undefined}
      aria-hidden="true"
    >
      {pattern(id).map((on, i) => (
        <i
          key={i}
          data-on={on ? "" : undefined}
          style={{ animationDelay: `${WAVE[i]}ms` }}
        />
      ))}
    </span>
  );
}
const SheetsLogo = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path
      d="M14.5 2H6.2A2.2 2.2 0 0 0 4 4.2v15.6A2.2 2.2 0 0 0 6.2 22h11.6a2.2 2.2 0 0 0 2.2-2.2V7.5z"
      fill="#0F9D58"
    />
    <path d="M14.5 2v3.8a1.7 1.7 0 0 0 1.7 1.7H20z" fill="#87CEAC" />
    <path d="M7.5 10.5h9v8h-9z" fill="#fff" />
    <path
      d="M11.4 10.5h1.2v8h-1.2zM7.5 13.1h9v1.1h-9zM7.5 15.8h9v1.1h-9z"
      fill="#0F9D58"
    />
  </svg>
);
const SlackLogo = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path
      fill="#E01E5A"
      d="M5.04 15.17a2.53 2.53 0 0 1-2.52 2.52A2.53 2.53 0 0 1 0 15.17a2.53 2.53 0 0 1 2.52-2.53h2.52zm1.27 0a2.53 2.53 0 0 1 2.53-2.53 2.53 2.53 0 0 1 2.52 2.53v6.31A2.53 2.53 0 0 1 8.84 24a2.53 2.53 0 0 1-2.53-2.52z"
    />
    <path
      fill="#36C5F0"
      d="M8.84 5.04a2.53 2.53 0 0 1-2.53-2.52A2.53 2.53 0 0 1 8.84 0a2.53 2.53 0 0 1 2.52 2.52v2.52zm0 1.27a2.53 2.53 0 0 1 2.52 2.53 2.53 2.53 0 0 1-2.52 2.52H2.52A2.53 2.53 0 0 1 0 8.84a2.53 2.53 0 0 1 2.52-2.53z"
    />
    <path
      fill="#2EB67D"
      d="M18.96 8.84a2.53 2.53 0 0 1 2.52-2.53A2.53 2.53 0 0 1 24 8.84a2.53 2.53 0 0 1-2.52 2.52h-2.52zm-1.27 0a2.53 2.53 0 0 1-2.53 2.52 2.53 2.53 0 0 1-2.52-2.52V2.52A2.53 2.53 0 0 1 15.16 0a2.53 2.53 0 0 1 2.53 2.52z"
    />
    <path
      fill="#ECB22E"
      d="M15.16 18.96a2.53 2.53 0 0 1 2.53 2.52A2.53 2.53 0 0 1 15.16 24a2.53 2.53 0 0 1-2.52-2.52v-2.52zm0-1.27a2.53 2.53 0 0 1-2.52-2.53 2.53 2.53 0 0 1 2.52-2.52h6.32A2.53 2.53 0 0 1 24 15.16a2.53 2.53 0 0 1-2.52 2.53z"
    />
  </svg>
);
const GmailLogo = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path fill="#4285F4" d="M2 6.5v11.8C2 19.2 2.8 20 3.7 20H7v-8.5z" />
    <path fill="#34A853" d="M17 20h3.3c.9 0 1.7-.8 1.7-1.7V6.5l-5 5z" />
    <path
      fill="#EA4335"
      d="M2 6.5 12 14l10-7.5V5.6C22 4 20.1 3 18.8 4L12 9 5.2 4C3.9 3 2 4 2 5.6z"
    />
    <path
      fill="#FBBC04"
      d="M17 11.5 22 7.7V5.6c0-1.6-1.9-2.6-3.2-1.6L17 5.3z"
    />
  </svg>
);
/** A step's mark on its white tile: the app's logo, the agent's pixels, or a line icon */
function StepMark({ step, busy }: { step: WfStep; busy?: boolean }) {
  return (
    <span className="ui-caw-tile">
      {step.mark === "sheets" ? (
        <SheetsLogo />
      ) : step.mark === "slack" ? (
        <SlackLogo />
      ) : step.mark === "gmail" ? (
        <GmailLogo />
      ) : step.mark === "agent" ? (
        <AgentMark id={step.id} busy={busy} />
      ) : step.mark === "clock" ? (
        <Clock3 />
      ) : (
        <Code />
      )}
    </span>
  );
}

/* ---------- The light along a line toward a running step: Agent Run's light ---------- */

const LIGHT = 44;
const LAYERS = 8;
function FlowLight({ d }: { d: string }) {
  const refs = useRef<(SVGPathElement | null)[]>([]);
  useEffect(() => {
    const layer = refs.current.filter(Boolean) as SVGPathElement[];
    if (!layer[0]?.getTotalLength || !layer[0].animate) return;
    const len = layer[0].getTotalLength();
    const ms = Math.max(700, Math.min(1400, len * 6));
    const anims = layer.map((el, k) => {
      const l = (LIGHT * (LAYERS - k)) / LAYERS;
      el.style.strokeDasharray = `${l} ${len + LIGHT * 2}`;
      const at = (c: number) => -(c - l / 2);
      return el.animate(
        [
          { strokeDashoffset: at(-LIGHT / 2), opacity: 1 },
          { strokeDashoffset: at(len + LIGHT / 2), opacity: 0, offset: 0.72 },
          { strokeDashoffset: at(len + LIGHT / 2), opacity: 0 },
        ],
        {
          duration: ms / 0.72,
          iterations: Infinity,
          easing: "cubic-bezier(0.45, 0, 0.3, 1)",
          fill: "both",
        },
      );
    });
    return () => anims.forEach((a) => a.cancel());
  }, [d]);
  return (
    <g className="ui-caw-light">
      {Array.from({ length: LAYERS }, (_, k) => (
        <path
          key={k}
          ref={(el) => {
            refs.current[k] = el;
          }}
          d={d}
        />
      ))}
    </g>
  );
}

const NODE_H = 88;
const HEAD = 26;
const ROW_GAP = 40;
type Point = { x: number; y: number };
type Edge = Link & {
  d: string;
  mid: [number, number];
  vertical?: boolean;
  ends: [number, number][];
};

// The illustration cannot be dragged. Fold entire branches onto the next
// row in a small pane so the result of a run stays in view.
type Columns = 2 | 4 | 5;
function layoutOf(width: number, columns: Columns) {
  // On short panes spend less width on connectors before shrinking text.
  const compact = columns === 4 && width < 936;
  const gap = compact ? 44 : 72;
  const groupGap = compact ? 80 : 96;
  const gaps =
    columns === 2 ? gap : 2 * gap + (columns === 4 ? groupGap : 2 * groupGap);
  const NODE_W = Math.min(
    224,
    Math.max(compact ? 148 : 174, Math.floor((width - gaps) / columns)),
  );
  const read = NODE_W + gap;
  const write = read + NODE_W + groupGap;
  const check = write + NODE_W + gap;
  const save = check + NODE_W + groupGap;
  const dy = NODE_H + HEAD + (columns === 5 ? ROW_GAP : 50);
  const at = (x: number, row = 0) => ({ x, y: HEAD + row * dy });
  const pos: Record<Id, Point> = {
    trigger: at(0),
    read: at(read),
    write: columns === 2 ? at(0, 1) : at(write),
    ask: at(columns === 5 ? write : read, 1),
    check: columns === 2 ? at(read / 2, 2) : at(check),
    save: columns === 5 ? at(save) : columns === 4 ? at(write, 1) : at(0, 3),
    review:
      columns === 5 ? at(save, 1) : columns === 4 ? at(check, 1) : at(read, 3),
  };
  const frames: { id: WfStep["group"]; step: Id; x: number; y: number }[] = [];
  for (const step of STEPS) {
    if (frames.some((f) => f.id === step.group)) continue;
    const p = pos[step.id];
    frames.push({ id: step.group, step: step.id, x: p.x, y: p.y - HEAD });
  }
  const r = 8;
  const edges: Edge[] = EDGES.map((e) => {
    const a = pos[e.from];
    const b = pos[e.to];
    if (columns !== 5 && a.y !== b.y) {
      // Keep the count above the elbow, clear of the next group tag.
      const x1 = a.x + NODE_W / 2;
      const x2 = b.x + NODE_W / 2;
      const y1 = a.y + NODE_H;
      const turn = y1 + 30;
      const dir = Math.sign(x2 - x1);
      return {
        ...e,
        d:
          dir === 0
            ? `M${x1} ${y1}V${b.y}`
            : `M${x1} ${y1}V${turn - r}Q${x1} ${turn} ${x1 + dir * r} ${turn}H${x2 - dir * r}Q${x2} ${turn} ${x2} ${turn + r}V${b.y}`,
        mid: [(x1 + x2) / 2, turn],
        vertical: dir === 0,
        ends: [
          [x1, y1],
          [x2, b.y],
        ],
      };
    }
    const x1 = a.x + NODE_W;
    const y1 = a.y + NODE_H / 2;
    const y2 = b.y + NODE_H / 2;
    if (Math.abs(y1 - y2) < 1)
      return {
        ...e,
        d: `M${x1} ${y1}H${b.x}`,
        mid: [(x1 + b.x) / 2, y1],
        ends: [
          [x1, y1],
          [b.x, y2],
        ],
      };
    // A branch to another row: across, a rounded turn down, a rounded turn back in
    const xm = x1 + 22;
    const s = Math.sign(y2 - y1);
    return {
      ...e,
      d: `M${x1} ${y1}H${xm - r}Q${xm} ${y1} ${xm} ${y1 + s * r}V${y2 - s * r}Q${xm} ${y2} ${xm + r} ${y2}H${b.x}`,
      mid: [(xm + b.x) / 2 + 4, y2],
      ends: [
        [x1, y1],
        [b.x, y2],
      ],
    };
  });
  return {
    pos,
    frames,
    edges,
    nodeWidth: NODE_W,
    w: Math.max(...Object.values(pos).map((p) => p.x)) + NODE_W,
    h: Math.max(...Object.values(pos).map((p) => p.y)) + NODE_H,
  };
}

export type WorkflowDemoBeat = (typeof beats)[number];
export function AiChatWorkflowCanvas({
  motion,
  label,
  beat,
}: WorkflowDemoProps & { beat: WorkflowDemoBeat }) {
  const stage = useRef<HTMLDivElement>(null);
  const [{ width, height }, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => {
      const width = el.clientWidth;
      const height = el.clientHeight;
      setSize((old) =>
        old.width === width && old.height === height ? old : { width, height },
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const room = width - 2 * Math.max(16, Math.round(width * 0.045));
  // Fold the last fork before the five-column labels become hard to read.
  const columns =
    width < 820 && height > width * 0.75 ? 2 : width < 1140 ? 4 : 5;
  const { pos, frames, edges, w, h, nodeWidth } = useMemo(
    () => layoutOf(room, columns),
    [room, columns],
  );
  const { states } = beat;
  const k = Math.min(1, room / w, (height - 16) / h);
  const x = (width - w * k) / 2;
  const y = (height - h * k) / 2;
  return (
    <div
      className="ui-caw"
      ref={stage}
      data-columns={columns}
      data-compact={nodeWidth < 174 || undefined}
    >
      <style href="ui-ai-chat-workflow-demo" precedence="default">
        {css}
      </style>
      <div
        className="ui-caw-world"
        style={{
          transform: k > 0 ? `translate(${x}px,${y}px) scale(${k})` : undefined,
        }}
      >
        {frames.map((f) => (
          <span
            key={f.id}
            className="ui-caw-group"
            data-skel={states[f.step] === "hidden" || undefined}
            style={{ left: f.x, top: f.y, width: nodeWidth }}
          >
            <span className="ui-caw-tag" data-tone={GROUPS[f.id]}>
              {label(f.id)}
            </span>
          </span>
        ))}
        <svg className="ui-caw-lines" aria-hidden="true">
          {edges.map((e) => {
            const state =
              states[e.to] === "skipped"
                ? "skipped"
                : states[e.from] === "done"
                  ? "done"
                  : states[e.to] === "hidden"
                    ? "hidden"
                    : "idle";
            return (
              <g key={e.to} data-edge={`${e.from}-${e.to}`} data-state={state}>
                <path
                  key={state === "hidden" ? "skeleton" : "edge"}
                  className="ui-caw-line"
                  d={e.d}
                  pathLength={state === "skipped" ? undefined : 1}
                />
                {states[e.to] === "running" && motion === "playing" && (
                  <FlowLight d={e.d} />
                )}
              </g>
            );
          })}
        </svg>
        {edges.map((e) => {
          if (states[e.to] === "hidden") return null;
          const count =
            states[e.from] === "done" && "count" in e ? e.count : undefined;
          const caption = count ?? ("branch" in e ? e.branch : undefined);
          return (
            caption && (
              <span
                key={caption}
                className="ui-caw-count"
                data-branch={!count || undefined}
                data-vertical={e.vertical || undefined}
                style={{ left: e.mid[0], top: e.mid[1] }}
              >
                {label(caption)}
              </span>
            )
          );
        })}
        {STEPS.map((s) => {
          const st = states[s.id];
          const { x: left, y: top } = pos[s.id];
          const style = { left, top, width: nodeWidth };
          if (st === "hidden")
            return (
              <div
                key={s.id + "-skel"}
                className="ui-caw-node"
                data-skel=""
                data-state={st}
                data-step={s.id}
                style={style}
              >
                <span className="ui-caw-node__top">
                  <i className="ui-caw-tile" />
                  <span className="ui-caw-node__who">
                    <i />
                    <i />
                  </span>
                </span>
                <i />
                <i />
              </div>
            );
          return (
            <div
              key={s.id}
              className="ui-caw-node"
              data-step={s.id}
              data-state={st}
              style={style}
            >
              <span className="ui-caw-node__top">
                <StepMark step={s} busy={st === "running"} />
                <span className="ui-caw-node__who">
                  <b dir="auto">{label(s.id)}</b>
                  <small dir="auto">
                    {s.sub === "triggerApp" || s.sub === "checkApp"
                      ? label(s.sub)
                      : s.sub}
                  </small>
                </span>
                {(st === "running" || st === "done") && (
                  <span className="ui-caw-status" data-status={st} data-icon="">
                    {st === "running" ? (
                      <LoaderCircle className="ui-caw-spin" />
                    ) : (
                      <Check size={11} strokeWidth={2.4} />
                    )}
                  </span>
                )}
              </span>
              <p
                className="ui-caw-node__task"
                dir="auto"
                data-live={st === "running" || undefined}
              >
                {label(`${s.id}Task`)}
              </p>
              <p className="ui-caw-node__meta">
                {st === "done" ? (
                  <>
                    {label(s.items)}
                    <span> · {s.took}</span>
                  </>
                ) : (
                  <span>{label(st)}</span>
                )}
              </p>
            </div>
          );
        })}
        <svg className="ui-caw-lines ui-caw-ports" aria-hidden="true">
          {edges.flatMap((e) =>
            e.ends.map(([cx, cy], i) => (
              <circle
                key={e.to + i}
                className="ui-caw-port"
                cx={cx}
                cy={cy}
                r={3.5}
                data-state={
                  states[e.from] === "done" && states[e.to] !== "skipped"
                    ? "done"
                    : "idle"
                }
              />
            )),
          )}
        </svg>
      </div>
    </div>
  );
}

const css = /* css */ `
.ui-caw {
  --card: var(--surface-raised);
  --text: var(--content-secondary);
  --strong: var(--content-primary);
  --ink: var(--content-primary);
  --muted: var(--content-muted);
  --chip: var(--action-neutral-surface);
  --ease: cubic-bezier(.22,1,.36,1);
  --caw-line: #83c7fe;
  --caw-shadow: 0 0 0 0.5px var(--aui-border, rgba(0, 0, 0, 0.06)), 0 1px 1px -1px rgba(0, 0, 0, 0.1), 0 1px 2px 0 rgba(0, 0, 0, 0.05);
  --caw-line-muted: rgba(0, 0, 0, 0.12);
  --caw-light: var(--aui-blue, #0190fe);
  --caw-run-bg: #008ff519;
  --caw-run-fg: #006dcbf2;
  --caw-ok-bg: #00a43319;
  --caw-ok-fg: #007d2ee0;
  position: relative;
  overflow: clip;
  width: 100%;
  min-height: 0;
  text-align: left;
}
:where(.dark, [data-theme="dark"]) .ui-caw {
  --caw-line: var(--aui-info, #4fb0fe);
  --caw-shadow: 0 0 0 0.5px var(--aui-border, rgba(255, 255, 255, 0.1)), 0 1px 2px 0 rgba(0, 0, 0, 0.4);
  --caw-line-muted: rgba(255, 255, 255, 0.14);
  --caw-light: #4fb0fe;
  --caw-run-bg: #0077ff3a;
  --caw-run-fg: #4fb0fe;
  --caw-ok-bg: #00f04a1f;
  --caw-ok-fg: #5fc88a;
}
.ui-caw-world { position: absolute; top: 0; left: 0; transform-origin: top left; }
.ui-caw-agent-mark { --caw-mark: rgba(0, 96, 226, 0.78); display: grid; flex: none; grid-template-columns: repeat(3, 3px); grid-auto-rows: 3px; gap: 1.5px; place-content: center; width: 16px; height: 16px; }
:where(.dark, [data-theme="dark"]) .ui-caw-agent-mark { --caw-mark: rgba(77, 141, 255, 0.85); }
.ui-caw-agent-mark i { border-radius: 0.75px; background: var(--caw-mark); opacity: 0; }
.ui-caw-agent-mark i[data-on] { opacity: 1; }
.ui-caw-agent-mark[data-busy] i { animation: ui-caw-pixel 1.2s ease-in-out infinite both; }
.ui-caw-agent-mark[data-busy] i:not([data-on]) { opacity: 0.16; }
@keyframes ui-caw-pixel { 0%, 100% { opacity: 1; } 50% { opacity: 0.2; } }
/* A step's tile: Agent Tree's avatar – 22px, white, a hairline, the app's logo, the agent's pixels or a line icon */
.ui-caw-tile { display: grid; flex: none; place-items: center; width: 22px; height: 22px; border-radius: 6px; background: var(--card); box-shadow: var(--caw-shadow); color: var(--muted); }
.ui-caw-tile > svg:not(.ui-caw-agent-mark) { width: 13px; height: 13px; }
/* Groups: only their name over the first card – the gap between groups does the rest */
.ui-caw-group { position: absolute; display: flex; align-items: center; height: 20px; animation: ui-caw-pop 360ms var(--ease) both; }
/* A group's name as a tag in its colour – on the canvas and over its steps in the logs */
.ui-caw-tag { --tag-bg: var(--chip); --tag-fg: var(--muted); display: inline-flex; flex: none; align-items: center; height: 20px; padding: 0 7px; border-radius: calc(var(--aui-radius-sm, 5px) - 1px); background: var(--tag-bg); font-size: 11px; font-weight: 500; line-height: 16px; white-space: nowrap; color: var(--tag-fg); }
/* A long group name ends in an ellipsis instead of running out of its column */
.ui-caw-tag { display: block; max-width: 100%; overflow: hidden; text-overflow: ellipsis; line-height: 20px; }
.ui-caw-tag[data-tone="blue"] { --tag-bg: #008ff519; --tag-fg: #006dcbf2; }
.ui-caw-tag[data-tone="pink"] { --tag-bg: #e8458b1a; --tag-fg: #c0266be6; }
.ui-caw-tag[data-tone="violet"] { --tag-bg: #7c3aed17; --tag-fg: #6d28d9e6; }
.ui-caw-tag[data-tone="green"] { --tag-bg: #00a43319; --tag-fg: #007d2ee0; }
.ui-caw-tag[data-tone="amber"] { --tag-bg: #ff9c0029; --tag-fg: var(--aui-warning, #b25e00); }
:where(.dark, [data-theme="dark"]) .ui-caw-tag[data-tone="blue"] { --tag-bg: #0077ff3a; --tag-fg: #4fb0fe; }
:where(.dark, [data-theme="dark"]) .ui-caw-tag[data-tone="pink"] { --tag-bg: #ff4f9a2b; --tag-fg: #ff8fbf; }
:where(.dark, [data-theme="dark"]) .ui-caw-tag[data-tone="violet"] { --tag-bg: #8b5cf633; --tag-fg: #b79cff; }
:where(.dark, [data-theme="dark"]) .ui-caw-tag[data-tone="green"] { --tag-bg: #00f04a1f; --tag-fg: #5fc88a; }
:where(.dark, [data-theme="dark"]) .ui-caw-tag[data-tone="amber"] { --tag-bg: #fb6a0025; --tag-fg: var(--aui-warning, #ffb35c); }

/* Lines: drawn in as the step appears, blue once data ran through, a light toward the running step */
.ui-caw-lines { position: absolute; top: 0; left: 0; width: 1px; height: 1px; overflow: visible; pointer-events: none; }
.ui-caw-line { fill: none; stroke: var(--caw-line-muted); stroke-width: 1.5; stroke-linecap: round; stroke-dasharray: 1 1; animation: ui-caw-draw 420ms var(--ease) both; transition: stroke 240ms ease; }
.ui-caw-lines g[data-state="done"] .ui-caw-line { stroke: var(--caw-line); }
@keyframes ui-caw-draw { from { stroke-dashoffset: 1; } to { stroke-dashoffset: 0; } }
.ui-caw-port { fill: var(--card); stroke: var(--caw-line-muted); stroke-width: 1.5; transition: stroke 300ms ease; }
.ui-caw-port[data-state="done"] { stroke: var(--caw-line); }
/* The dots sit over the cards' edges */
.ui-caw-ports { z-index: 4; }
.ui-caw-lines g[data-state="skipped"] .ui-caw-line { stroke-dasharray: 3 4; animation: none; }
.ui-caw-light path { fill: none; stroke: var(--caw-light); filter: drop-shadow(0 0 1.5px color-mix(in srgb, var(--caw-light) 30%, transparent)); stroke-width: 1.5; stroke-linecap: butt; stroke-opacity: 0.2; opacity: 0; }
/* What left a step: a small count over the line */
.ui-caw-count { position: absolute; z-index: 2; translate: -50% calc(-100% - 4px); font-size: 11px; line-height: 14px; white-space: nowrap; font-variant-numeric: tabular-nums; color: var(--muted); animation: ui-caw-count 300ms var(--ease) both; }
@keyframes ui-caw-count { from { opacity: 0; scale: 0.85; } }
/* A branch's name before anything ran through it */
.ui-caw-count[data-vertical] { translate: 8px -50%; }
.ui-caw-count[data-branch] { font-style: italic; opacity: 0.8; }

/* A step: Agent Tree's small white card – avatar, name and app, status; what it does; what it gave and how long it took */
.ui-caw-node { position: absolute; z-index: 3; display: grid; grid-template-rows: 22px 16px 20px; gap: 6px; height: ${NODE_H}px; padding: 10px 10px 8px; border-radius: calc(var(--aui-radius-lg, 10px) - 2px); background: var(--aui-surface, var(--card)); box-shadow: var(--aui-shadow-card, var(--caw-shadow)); animation: ui-caw-pop 360ms var(--ease) both; transition: box-shadow 200ms ease, opacity 240ms ease; }
.ui-caw-node > * { min-width: 0; }
.ui-caw-node:is([data-state="idle"], [data-state="skipped"]) { opacity: 0.6; }
.ui-caw-node[data-skel] { cursor: default; pointer-events: none; animation: none; opacity: 1; }
.ui-caw-node[data-skel] > :not(.ui-caw-node__top) { align-self: center; }
.ui-caw-node__top { display: flex; align-items: center; gap: 8px; min-width: 0; }
.ui-caw-node__who { display: grid; flex: 1; min-width: 0; }
.ui-caw-node__who b { overflow: hidden; font-size: 13px; font-weight: 500; line-height: 16px; white-space: nowrap; text-overflow: ellipsis; color: var(--strong); }
.ui-caw-node__who small { overflow: hidden; font-size: 11px; line-height: 14px; white-space: nowrap; text-overflow: ellipsis; color: var(--muted); }
.ui-caw-node__task { margin: 0; overflow: hidden; font-size: 12px; line-height: 16px; white-space: nowrap; text-overflow: ellipsis; color: var(--text, var(--muted)); }
/* Running: Agent Crew's shimmer over what it does */
.ui-caw-node__task[data-live] { background: linear-gradient(90deg, var(--muted) 0 35%, var(--strong) 50%, var(--muted) 65% 100%) 100% 0 / 260% 100%; -webkit-background-clip: text; background-clip: text; -webkit-text-fill-color: transparent; animation: ui-caw-shine 2s linear infinite; }
@keyframes ui-caw-shine { to { background-position: -160% 0; } }
.ui-caw-node__meta { display: flex; align-items: center; margin: 0; overflow: hidden; font-size: 11px; font-weight: 500; line-height: 20px; white-space: nowrap; text-overflow: ellipsis; font-variant-numeric: tabular-nums; color: var(--ink); }
.ui-caw-node__meta span { font-weight: 400; color: var(--muted); }
/* Agent Tree status: blue running, green done. */
.ui-caw-status { display: inline-flex; flex: none; align-self: start; align-items: center; gap: 4px; height: 18px; padding: 0 6px 0 4px; border-radius: calc(var(--aui-radius-sm, 5px) - 1px); background: var(--chip); font-size: 11px; font-weight: 500; line-height: 16px; white-space: nowrap; color: var(--muted); }
/* On a card the pill is its icon alone, as Agent Crew's small cards – the name keeps the room */
.ui-caw-status[data-icon] { width: 18px; padding: 0; justify-content: center; align-self: center; }
.ui-caw-status[data-status="running"] { background: var(--caw-run-bg); color: var(--caw-run-fg); }
.ui-caw-status[data-status="done"] { background: var(--caw-ok-bg); color: var(--caw-ok-fg); }
.ui-caw-status .ui-caw-spin { width: 10px; height: 10px; }
@keyframes ui-caw-pop { from { opacity: 0; transform: translateY(6px) scale(0.97); } }
.ui-caw-spin { animation: ui-caw-rotate 850ms linear infinite; }
@keyframes ui-caw-rotate { to { transform: rotate(1turn); } }
.ui-caw-node__meta span { white-space: pre; }
.ui-caw[data-compact] .ui-caw-node { padding-inline: 7px; }
.ui-caw[data-compact] .ui-caw-node__top { gap: 4px; }
.ui-caw[data-compact] :is(.ui-caw-count, .ui-caw-tag, .ui-caw-node__meta, .ui-caw-node__who small) { font-size: 12px; }
.ui-caw-group[data-skel] { opacity: .4; }
.ui-caw-lines g[data-state="hidden"] path { animation: none; opacity: .7; }
.ui-caw-node[data-skel] { opacity: .62; }
.ui-caw-node[data-skel] i { display: block; background: var(--border-strong); border-radius: 5px; box-shadow: none; }
.ui-caw-node[data-skel] .ui-caw-node__who { gap: 5px; }
.ui-caw-node[data-skel] .ui-caw-node__who i { width: 62%; height: 6px; }
.ui-caw-node[data-skel] .ui-caw-node__who i + i { width: 40%; }
.ui-caw-node[data-skel] > i { width: 84%; height: 7px; }
.ui-caw-node[data-skel] > i:last-child { width: 37%; }
.ui-atw[data-motion="paused"] .ui-caw * { animation-play-state: paused; }
.ui-atw[data-motion="still"] .ui-caw * { animation: none; transition: none; }
`;
