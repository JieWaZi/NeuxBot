"use client";

// affectUI Agent Team prompt, composed with the canvas from AI Chat / Workflow Builder.
// See THIRD_PARTY_NOTICES.md.
import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  AiChatWorkflowCanvas,
  GLOW_MS,
  MOVE_MS,
  useDemoSchedule,
  type WorkflowDemoBeat,
  type WorkflowDemoProps,
} from "./ai-chat-workflow";

// Reveal whole characters, including when the typeface has variable widths.
function TypedPrompt({
  prompt,
  playing,
}: {
  prompt: string;
  playing: boolean;
}) {
  const [typed, setTyped] = useState(0);
  const letters = Array.from(prompt);
  const count = letters.length;
  const offsets = useMemo(
    () =>
      Array.from({ length: count }, (_, i) => 180 + (1200 * (i + 1)) / count),
    [count],
  );
  useDemoSchedule(playing, offsets, (i) => setTyped(i + 1));
  return letters.slice(0, typed).join("");
}

// The rounded path keeps the highlight moving at the same speed on the short
// and long sides of the real field, including when it is resized.
function LandingRing() {
  const id = useId();
  return (
    <svg className="ui-atw-ring" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={id}>
          <stop stopColor="var(--aui-pink)" />
          <stop offset=".52" stopColor="var(--aui-purple)" />
          <stop offset="1" stopColor="var(--aui-blue)" />
        </linearGradient>
      </defs>
      <g stroke={`url(#${id})`}>
        <rect
          width="100%"
          height="100%"
          rx="17"
          strokeWidth="1.4"
          opacity=".52"
        />
        <rect
          className="ui-atw-trace"
          width="100%"
          height="100%"
          rx="17"
          pathLength="1"
          strokeWidth="2"
          strokeLinecap="round"
          strokeDasharray=".14 .86"
        />
      </g>
    </svg>
  );
}

export function AgentTeamWorkflow({
  motion,
  prompt,
  label,
  composer,
  onLandingHostChange,
  beat,
}: WorkflowDemoProps & {
  prompt: string;
  composer: HTMLDivElement | null;
  onLandingHostChange: (element: HTMLDivElement | null) => void;
  beat: WorkflowDemoBeat;
}) {
  const scene = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  const finished = beat.phase === "ready";
  // The editor releases its empty-draft host on the first keystroke.
  // Keep the portal on the same element for exactly the life of the ring.
  const landingRef = useCallback(
    (overlay: HTMLDivElement | null) => {
      onLandingHostChange(overlay ? composer : null);
    },
    [composer, onLandingHostChange],
  );
  useLayoutEffect(() => {
    const el = scene.current;
    if (!el || !composer || finished) return;
    // The bottom of the preview and the top of the input share a layout boundary.
    const measure = () => {
      const height = el.clientHeight;
      if (!height) return;
      setCompact(height <= 185);
      const top = parseFloat(getComputedStyle(el).paddingTop) || 0;
      composer.style.setProperty("--atw-rise", `${top - height}px`);
    };
    measure();
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(measure)
        : null;
    observer?.observe(el);
    return () => {
      observer?.disconnect();
      composer.style.removeProperty("--atw-rise");
    };
  }, [composer, finished]);
  return (
    <div
      className="ui-atw"
      data-workflow-intro
      data-motion={motion}
      data-phase={beat.phase}
      aria-hidden="true"
    >
      <style href="ui-agent-team-workflow" precedence="default">
        {css}
      </style>
      <div ref={scene} className="ui-atw-scene">
        {composer &&
          !finished &&
          !compact &&
          createPortal(
            <div
              ref={beat.phase === "land" ? landingRef : undefined}
              className="ui-atw-prompt"
              aria-hidden="true"
              data-motion={motion}
              data-lifted={
                (beat.phase !== "move" && beat.phase !== "land") || undefined
              }
              data-phase={beat.phase}
            >
              {beat.phase === "land" && <LandingRing />}
              <span className="ui-atw-text">
                <bdi>
                  {beat.phase === "typing" ? (
                    <TypedPrompt
                      key={prompt}
                      prompt={prompt}
                      playing={motion === "playing"}
                    />
                  ) : (
                    prompt
                  )}
                </bdi>
                <span className="ui-atw-caret" />
              </span>
              <span className="ui-atw-send">
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    className="ui-atw-arrow"
                    d="M12 18.5v-13M6.5 11 12 5.5l5.5 5.5"
                  />
                  <path
                    className="ui-atw-check"
                    d="m5.5 12.5 4.5 4.25L18.5 7.5"
                  />
                </svg>
              </span>
            </div>,
            composer,
          )}
        <AiChatWorkflowCanvas motion={motion} label={label} beat={beat} />
      </div>
    </div>
  );
}

const css = /* css */ `
.ui-atw {
  --atw-height: 476px;
  --atw-rest: 400px;
  position: relative;
  container-type: size;
  height: var(--atw-height);
  max-height: 100%;
  color: var(--content-primary);
}
.ui-atw-scene {
  --atw-head: 96px;
  height: 100%;
  display: grid;
  grid-template-rows: var(--atw-head) minmax(0, 1fr);
  grid-template-columns: minmax(0, 1fr);
  padding-block: 24px 56px;
}
.ui-atw-scene .ui-caw { grid-row: 2; }
@container (width < 820px) {
  .ui-atw { --atw-height: 726px; --atw-rest: 640px; }
  .ui-atw-scene { --atw-head: 66px; padding-block: 22px 30px; }
}
@container (max-height: 390px) {
  .ui-atw-scene { --atw-head: 60px; padding-block: 12px 16px; }
}
@container (max-height: 185px) {
  .ui-atw-scene { --atw-head: 0px; padding-block: 4px; }
}

/* The live composer stays in its normal layout slot. Lift that same box over
   the diagram, with just the example text and checkmark layered over its controls. */
[data-prompt-host]:has(> .ui-atw-prompt) {
  position: relative;
  isolation: isolate;
  margin-inline: auto;
  width: min(100%, 36rem);
  --atw-ease: cubic-bezier(.5, 0, .42, 1);
}
[data-prompt-host]:has(> .ui-atw-prompt[data-lifted]) {
  width: min(100%, 370px);
  translate: 0 var(--atw-rise);
}
[data-prompt-host]:has(> .ui-atw-prompt[data-lifted]) :is([data-chat-composer-surface], [data-chat-composer-stack]) {
  border-radius: 24px;
}
[data-prompt-host]:has(> .ui-atw-prompt[data-lifted]) [data-composer-prompt] { opacity: 0; }
.ui-atw-prompt {
  position: absolute;
  z-index: 3;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 0 7px 0 19px;
  pointer-events: none;
  user-select: none;
  container-type: inline-size;
  color: var(--content-primary);
}
/* Let the example arrow receive the same skip click as its text, even
   above the disabled send button. Hand control back as the field moves. */
.ui-atw-prompt[data-lifted] { pointer-events: auto; cursor: text; }
.ui-atw-prompt[data-lifted] .ui-atw-send { cursor: pointer; }
.ui-atw-text {
  display: flex;
  align-items: center;
  min-width: 0;
  white-space: pre;
  font-size: clamp(10.5px, 4.1cqw, 14px);
  line-height: 1.3;
  letter-spacing: -.01em;
}
.ui-atw-text bdi { overflow: hidden; }
.ui-atw-caret {
  flex: none;
  width: 1.6px;
  height: 17px;
  margin-left: 2px;
  border-radius: 1px;
  background: currentColor;
  opacity: 0;
}
.ui-atw-prompt[data-phase="typing"] .ui-atw-caret { opacity: 1; animation: ui-atw-blink 1s steps(1) infinite; }
.ui-atw-send {
  flex: none;
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 50%;
  color: var(--aui-info);
  background: var(--status-info-surface);
  transition: background .2s, color .2s;
}
.ui-atw-send svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; }
.ui-atw-arrow { opacity: 0; }
.ui-atw-prompt[data-phase="typing"] .ui-atw-send { background: var(--aui-blue); color: white; }
.ui-atw-prompt[data-phase="typing"] .ui-atw-arrow { opacity: 1; }
.ui-atw-prompt[data-phase="typing"] .ui-atw-check { opacity: 0; }
.ui-atw-prompt[data-phase="sent"] .ui-atw-send { animation: ui-atw-press 320ms var(--atw-ease); }
@keyframes ui-atw-blink { 50% { opacity: 0; } }
@keyframes ui-atw-press { 40% { transform: scale(.86); } }

/* The diagram steps back as the field crosses it. Its final position uses the
   space released by the example. */
.ui-atw:is([data-phase="move"], [data-phase="land"], [data-phase="ready"]) {
  height: var(--atw-rest);
}
.ui-atw:is([data-phase="move"], [data-phase="land"], [data-phase="ready"]) .ui-atw-scene {
  grid-template-rows: 0px minmax(0, 1fr);
}
.ui-atw[data-phase="move"] { animation: ui-atw-fold ${MOVE_MS}ms ease-in-out both; }
@keyframes ui-atw-fold { from { height: var(--atw-height); } }
.ui-atw[data-phase="move"] .ui-atw-scene { animation: ui-atw-yield ${MOVE_MS}ms ease-in-out both; }
@keyframes ui-atw-yield {
  from { grid-template-rows: var(--atw-head) minmax(0, 1fr); }
  48% { opacity: .48; }
}
[data-prompt-host]:has(> .ui-atw-prompt[data-phase="move"]) {
  animation: ui-atw-move ${MOVE_MS}ms var(--atw-ease) both;
}
@keyframes ui-atw-move {
  from { translate: 0 var(--atw-rise); width: min(100%, 370px); }
  to { translate: 0 0; width: min(100%, 36rem); }
}
[data-prompt-host]:has(> .ui-atw-prompt[data-phase="move"]) :is([data-chat-composer-surface], [data-chat-composer-stack]) {
  animation: ui-atw-round ${MOVE_MS}ms var(--atw-ease) both;
}
@keyframes ui-atw-round { from { border-radius: 24px; } }
.ui-atw-prompt[data-phase="move"] { animation: ui-atw-out ${MOVE_MS}ms ease both; }
@keyframes ui-atw-out { 0%, 36% { opacity: 1; } 56%, 100% { opacity: 0; } }
[data-prompt-host]:has(> .ui-atw-prompt[data-phase="move"]) [data-composer-prompt] {
  animation: ui-atw-in ${MOVE_MS}ms ease both;
}
@keyframes ui-atw-in { 0%, 46% { opacity: 0; } 70%, 100% { opacity: 1; } }
.ui-atw-prompt[data-phase="land"] > span { visibility: hidden; }
.ui-atw-ring {
  position: absolute;
  inset: -1px;
  width: calc(100% + 2px);
  height: calc(100% + 2px);
  overflow: visible;
  animation: ui-atw-ring ${GLOW_MS}ms ease-in-out both;
}
.ui-atw-trace { animation: ui-atw-lap ${GLOW_MS}ms linear both; }
@keyframes ui-atw-lap {
  from { stroke-dashoffset: .07; }
  64%, to { stroke-dashoffset: -.93; }
}
@keyframes ui-atw-ring {
  from { opacity: 0; }
  9%, 52% { opacity: 1; }
  95%, to { opacity: 0; }
}
[data-prompt-host]:has(> .ui-atw-prompt)::before {
  content: "";
  position: absolute;
  z-index: -1;
  pointer-events: none;
  inset: -3px;
  border-radius: 18px;
  background: linear-gradient(95deg, var(--aui-pink), var(--aui-purple) 58%, var(--aui-blue));
  filter: blur(14px);
  opacity: 0;
  transition: opacity 400ms ease;
}
[data-prompt-host]:has(> .ui-atw-prompt:is([data-phase="sent"], [data-phase="build"]))::before {
  opacity: .14;
}
[data-prompt-host]:has(> .ui-atw-prompt[data-phase="land"])::before {
  animation: ui-atw-glow ${GLOW_MS}ms ease-in-out both;
}
@keyframes ui-atw-glow {
  from { opacity: 0; }
  10% { opacity: .30; }
  52% { opacity: .19; }
  95%, to { opacity: 0; }
}
.ui-atw[data-motion="paused"],
.ui-atw[data-motion="paused"] *,
[data-prompt-host]:has(> .ui-atw-prompt[data-motion="paused"]),
[data-prompt-host]:has(> .ui-atw-prompt[data-motion="paused"])::before,
[data-prompt-host]:has(> .ui-atw-prompt[data-motion="paused"]) * { animation-play-state: paused; }
.ui-atw[data-motion="still"] * { animation: none; transition: none; }
`;
