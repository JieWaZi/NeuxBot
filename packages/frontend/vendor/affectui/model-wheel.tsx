// components/ui/model-wheel.tsx
"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";

/*
 * Model Wheel – AI model names on a turning drum, adapted to the Settings preview and the host’s runtime icons.
 * The list sits on a cylinder: rows bend away and fade towards the top and bottom edge.
 * Every few seconds the drum rolls one model further and locks onto it like a magnet;
 * the model in the middle sits on a soft gray fill that follows the length of its name.
 * Grab it and spin it: a flick keeps it turning, then it snaps onto the closest model. Hover holds it.
 * Runs only while on screen; prefers-reduced-motion keeps it still – no auto turn, and a drag lands without swinging.
 */

/** Labels may be masked fields in a decorative preview. */
export type WheelModel = { name: ReactNode; icon: ReactNode };

const ROW = 44;
const STEP = 20; // degrees between two rows on the drum
const RADIUS = ROW / 2 / Math.tan(((STEP / 2) * Math.PI) / 180);
const VISIBLE = 4; // rows above and below the middle that are drawn

export function ModelWheel({
  models,
  hold = 1500,
  still = false,
}: {
  models: readonly WheelModel[];
  hold?: number;
  /** A short list can show a fixed configuration instead of rotating through options. */
  still?: boolean;
}) {
  const n = models.length;
  const root = useRef<HTMLDivElement>(null);
  const rows = useRef<(HTMLDivElement | null)[]>([]);

  useLayoutEffect(() => {
    const el = root.current;
    if (!el || !n) return;
    let offset = 0;

    // Places every row on the drum for the current offset
    const resizeFill = () => {
      // Measure before transforms and CSS zoom, including the active font weight.
      const label = el.querySelector<HTMLElement>(
        ".ui-mw-row[data-active] .ui-mw-label",
      );
      if (label)
        el.style.setProperty("--ui-mw-fill-w", `${label.offsetWidth + 28}px`);
    };
    const place = () => {
      let changed = false;
      rows.current.forEach((row, i) => {
        if (!row) return;
        let rel = (((i - offset) % n) + n) % n;
        if (rel > n / 2) rel -= n;
        const angle = rel * STEP;
        const hidden = Math.abs(rel) > VISIBLE;
        // On a short drum fade the last row out before it wraps to the other side.
        const edge = Math.min(1, (n / 2 - Math.abs(rel)) * 2);
        row.style.transform = `translateZ(${-RADIUS}px) rotateX(${-angle}deg) translateZ(${RADIUS}px)`;
        row.style.opacity = hidden
          ? "0"
          : String(
              edge * Math.max(0, Math.cos((angle * Math.PI) / 180)) ** 1.6,
            );
        const active = Math.abs(rel) < 0.5;
        if (active && !row.hasAttribute("data-active")) changed = true;
        row.toggleAttribute("data-active", active);
      });
      if (changed) resizeFill();
    };
    place();
    resizeFill();
    const resize =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(resizeFill)
        : null;
    el.querySelectorAll(".ui-mw-label").forEach((label) =>
      resize?.observe(label),
    );
    if (still || n < 3) return () => resize?.disconnect();
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");

    /*
     * One spring moves the drum: it pulls the offset towards the nearest row like a magnet,
     * overshoots a touch and settles. Dragging sets the offset directly; letting go keeps the
     * swing going and the spring locks onto the row it lands closest to.
     */
    let vel = 0; // rows per second
    let target = 0;
    let stiffness = 0;
    let damping = 0;
    let frame = 0;
    let last = 0;
    let timer = 0;
    let visible = typeof IntersectionObserver !== "function";
    let hovered = false;
    let drag: { y: number; offset: number; t: number } | null = null;

    const spring = (k: number, ratio: number) => {
      stiffness = k;
      damping = 2 * Math.sqrt(k) * ratio;
    };
    const loop = (now: number) => {
      const dt = Math.min(0.032, (now - last) / 1000);
      last = now;
      if (!drag) {
        const force = stiffness * (target - offset) - damping * vel;
        vel += force * dt;
        offset += vel * dt;
        if (Math.abs(target - offset) < 0.0005 && Math.abs(vel) < 0.01) {
          offset = target = ((target % n) + n) % n;
          vel = 0;
          place();
          frame = 0;
          schedule();
          return;
        }
      }
      place();
      frame = requestAnimationFrame(loop);
    };
    const run = () => {
      if (frame) return;
      last = performance.now();
      frame = requestAnimationFrame(loop);
    };

    // Auto turn: a slow, soft spring to the next row
    const schedule = () => {
      window.clearTimeout(timer);
      if (
        motion?.matches ||
        !visible ||
        document.hidden ||
        hovered ||
        drag ||
        frame
      )
        return;
      timer = window.setTimeout(() => {
        // Turns downwards: the model above rolls into the middle
        target = Math.round(offset) - 1;
        spring(70, 0.66);
        run();
      }, hold);
    };

    const onDown = (e: PointerEvent) => {
      if (e.button !== 0 || drag) return;
      e.preventDefault(); // no text selection or native drag while spinning
      window.clearTimeout(timer);
      el.setPointerCapture?.(e.pointerId);
      el.setAttribute("data-dragging", "");
      drag = { y: e.clientY, offset, t: performance.now() };
      vel = 0;
      run();
    };
    const onMove = (e: PointerEvent) => {
      if (!drag) return;
      // The button was released somewhere we didn't hear about (outside the window, another frame) – let go now
      if (e.buttons === 0) return onUp();
      const now = performance.now();
      const raw =
        drag.offset + (drag.y - e.clientY) / (ROW * (el.currentCSSZoom || 1));
      // Detents while dragging: each row pulls the wheel in a little, so it ticks from model to model
      const next = raw - Math.sin(2 * Math.PI * raw) * 0.07;
      // Smoothed speed, so a quick flick keeps spinning after the release
      const instant = (next - offset) / Math.max(0.008, (now - drag.t) / 1000);
      vel = vel * 0.6 + instant * 0.4;
      offset = next;
      drag.t = now;
    };
    const onUp = () => {
      if (!drag) return;
      drag = null;
      el.removeAttribute("data-dragging");
      // Reduced motion: no swing and no overshoot – it lands on the closest row at once
      if (motion?.matches) {
        offset = target = ((Math.round(offset) % n) + n) % n;
        vel = 0;
        cancelAnimationFrame(frame);
        frame = 0;
        place();
        return;
      }
      // Throw: the swing carries on a little, then the magnet locks the closest row
      target = Math.round(offset + vel * 0.22);
      spring(140, 0.68);
      run();
    };

    const syncMotion = () => {
      if (!visible || document.hidden || motion?.matches) {
        window.clearTimeout(timer);
        cancelAnimationFrame(frame);
        frame = 0;
        drag = null;
        el.removeAttribute("data-dragging");
        offset = Math.round(offset);
        vel = 0;
        place();
      } else schedule();
    };
    const io =
      typeof IntersectionObserver === "function"
        ? new IntersectionObserver(([entry]) => {
            visible = Boolean(entry?.isIntersecting);
            syncMotion();
          })
        : null;
    if (io) io.observe(el);
    else schedule();
    motion?.addEventListener?.("change", syncMotion);
    document.addEventListener("visibilitychange", syncMotion);
    const enter = () => {
      hovered = true;
      window.clearTimeout(timer);
    };
    const leave = () => {
      hovered = false;
      schedule();
    };
    el.addEventListener("pointerenter", enter);
    el.addEventListener("pointerleave", leave);
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);
    // Releasing outside the wheel or losing the capture always ends the spin
    el.addEventListener("lostpointercapture", onUp);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("blur", onUp);

    return () => {
      resize?.disconnect();
      io?.disconnect();
      motion?.removeEventListener?.("change", syncMotion);
      document.removeEventListener("visibilitychange", syncMotion);
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      el.removeEventListener("pointerenter", enter);
      el.removeEventListener("pointerleave", leave);
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onUp);
      el.removeEventListener("lostpointercapture", onUp);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("blur", onUp);
    };
  }, [n, hold, still]);

  return (
    <div
      ref={root}
      className="ui-mw"
      aria-hidden="true"
      data-still={still || n < 3 || undefined}
    >
      <div className="ui-mw-fill" aria-hidden="true" />
      <div className="ui-mw-drum" aria-hidden="true">
        {models.map((m, i) => (
          <div
            key={i}
            ref={(node) => {
              rows.current[i] = node;
            }}
            className="ui-mw-row"
          >
            <span className="ui-mw-label">
              {m.icon}
              <span>{m.name}</span>
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
