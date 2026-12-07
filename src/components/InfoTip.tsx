"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/** Small "i" badge that reveals an explanation on hover/focus — a CSS-only tooltip (no JS
 * state), so it's cheap to drop next to any config input.
 *
 * `floating` (opt-in): the bubble renders in a portal on document.body with fixed
 * positioning, so a scrolling or overflow-hidden parent (e.g. a table in a scroll box) cannot
 * clip it. It also opens on tap, and it stays inside the viewport. The default stays CSS-only. */
export default function InfoTip({ text, floating = false }: { text: string; floating?: boolean }) {
  if (floating) return <FloatingTip text={text} />;
  return <span className="info-tip" tabIndex={0} aria-label={text} data-tip={text} />;
}

const GAP = 7;
const EDGE = 8;

function FloatingTip({ text }: { text: string }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  const close = useCallback(() => {
    setOpen(false);
    setPos(null);
  }, []);

  // Place the bubble above the badge (below it if there is no room), clamped to the viewport.
  useLayoutEffect(() => {
    if (!open) return;
    const a = anchor.current?.getBoundingClientRect();
    const b = bubble.current?.getBoundingClientRect();
    if (!a || !b) return;
    const vw = document.documentElement.clientWidth;
    const left = Math.min(Math.max(EDGE, a.left - 12), Math.max(EDGE, vw - b.width - EDGE));
    const above = a.top - GAP - b.height;
    const top = above >= EDGE ? above : a.bottom + GAP;
    setPos((p) => (p && p.left === left && p.top === top ? p : { left, top }));
  }, [open, text]);

  // A fixed bubble does not follow the page: close it on scroll, resize, or a tap elsewhere.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (anchor.current && !anchor.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close]);

  return (
    <>
      <span
        ref={anchor}
        className="info-tip info-tip-floating"
        tabIndex={0}
        role="button"
        aria-label={text}
        aria-expanded={open}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={close}
        onFocus={() => setOpen(true)}
        onBlur={close}
        onClick={(e) => {
          // Inside a clickable row, a tap on the badge only opens the tip.
          e.stopPropagation();
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") e.stopPropagation();
        }}
      />
      {open &&
        createPortal(
          <div
            ref={bubble}
            className="info-tip-bubble"
            role="tooltip"
            style={pos ? { left: pos.left, top: pos.top } : { left: 0, top: 0, visibility: "hidden" }}
          >
            {text}
          </div>,
          document.body,
        )}
    </>
  );
}
