import { PetBubble, type Speech } from "./PetSpeech";
import { useEffect, useRef, useState, type ReactNode, type PointerEvent } from "react";

type Point = { x: number; y: number };
const clamp = (n: number, max: number) => Math.min(max, Math.max(0, n));

function readPosition(key: string): Point {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "null");
    if (Number.isFinite(value?.x) && Number.isFinite(value?.y))
      return { x: clamp(value.x, 1), y: clamp(value.y, 1) };
  } catch {
    /* Storage may be unavailable. */
  }
  return { x: 1, y: 0.76 };
}

type Props = {
  storageKey: string;
  name: string;
  avatar: ReactNode;
  speech: Speech | null;
  still?: boolean;
  children: ReactNode;
  open: boolean;
  onOpen: (open: boolean) => void;
};

export function FloatingPet({ storageKey, name, avatar, speech, still, children, open, onOpen }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ id: number; start: Point; origin: Point } | null>(null);
  const moved = useRef(false);
  const [position, setPosition] = useState(() => readPosition(storageKey));
  const [bounds, setBounds] = useState({ width: 0, height: 0, size: 0 });
  useEffect(() => {
    const area = root.current!,
      pet = button.current!;
    const observer = new ResizeObserver(() => {
      setBounds({ width: area.clientWidth, height: area.clientHeight, size: pet.offsetWidth });
    });
    observer.observe(area);
    observer.observe(pet);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!open) return;
    function dismiss(e: globalThis.PointerEvent) {
      if (!root.current?.contains(e.target as Node)) onOpen(false);
    }
    function escape(e: KeyboardEvent) {
      if (e.key === "Escape") {
        onOpen(false);
        button.current?.focus();
      }
    }
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [open, onOpen]);

  const { width, height, size } = bounds;
  const maxX = Math.max(0, width - size),
    maxY = Math.max(0, height - size);
  const left = position.x * maxX,
    top = position.y * maxY;
  function place(x: number, y: number, persist: boolean) {
    const next = { x: clamp(x / (maxX || 1), 1), y: clamp(y / (maxY || 1), 1) };
    setPosition(next);
    if (persist) {
      try {
        localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        /* Session only. */
      }
    }
  }
  function move(e: PointerEvent<HTMLButtonElement>, end = false) {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.start.x,
      dy = e.clientY - d.start.y;
    if (end) drag.current = null;
    // Browsers can suppress the synthetic click immediately after a touch drag.
    if (!moved.current && Math.hypot(dx, dy) < 7) {
      if (end) onOpen(!open);
      return;
    }
    moved.current = true;
    if (open) onOpen(false);
    place(d.origin.x + dx, d.origin.y + dy, end);
  }

  const right = maxX - left;
  const availableSide = Math.max(left, right) - 10;
  const menuWidth = Math.min(width, 300, availableSide >= 240 ? availableSide : 300);
  const side = Math.max(left, right) >= menuWidth + 10;
  const above = top > maxY / 2;
  const menuPosition = side
    ? {
        left: right >= left ? left + size + 10 : left - menuWidth - 10,
        top: clamp(top - 40, Math.max(0, height - 340)),
        maxHeight: Math.min(height, 340),
      }
    : {
        left: clamp(left + (size - menuWidth) / 2, width - menuWidth),
        ...(above ? { bottom: height - top + 6 } : { top: top + size + 6 }),
        maxHeight: Math.max(top, maxY - top) - 6,
      };
  const bubbleWidth = Math.min(width, 216);
  const center = left + size / 2;
  const bubbleLeft = clamp(center - bubbleWidth / 2, width - bubbleWidth);
  const below = top < maxY - top;
  return (
    <div ref={root} className="pet-area">
      <button
        type="button"
        className="pet-link"
        ref={button}
        style={{ left, top, visibility: size ? "visible" : "hidden" }}
        aria-expanded={open}
        aria-label={name + " · 伙伴互动"}
        title="拖动换位置，轻点互动，方向键微调"
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0) return;
          moved.current = false;
          drag.current = {
            id: e.pointerId,
            start: { x: e.clientX, y: e.clientY },
            origin: { x: left, y: top },
          };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => move(e)}
        onPointerUp={(e) => move(e, true)}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
        onClick={(e) => {
          if (e.detail === 0) onOpen(!open); // Keyboard or assistive activation
        }}
        onKeyDown={(e) => {
          const delta: Record<string, number[]> = {
            ArrowLeft: [-16, 0],
            ArrowRight: [16, 0],
            ArrowDown: [0, 16],
            ArrowUp: [0, -16],
          };
          if (!delta[e.key]) return;
          e.preventDefault();
          const [dx, dy] = delta[e.key];
          place(left + dx, top + dy, true);
        }}
      >
        {avatar}
      </button>
      {!open && speech && size > 0 && (
        <div
          className="pet-caption"
          style={{
            width: bubbleWidth,
            left: bubbleLeft,
            ...(below ? { top: top + size + 9 } : { bottom: height - top + 9 }),
          }}
        >
          <PetBubble key={speech.id} speech={speech} still={still} below={below} tip={center - bubbleLeft} />
        </div>
      )}
      {open && (
        <div
          className="growth pet-menu"
          role="group"
          aria-label="伙伴互动"
          style={{ width: menuWidth, ...menuPosition }}
        >
          {children}
        </div>
      )}
    </div>
  );
}
