// The ten high-craft transitions of the app: squash, hold, magnet, pill,
// skeleton handoff, button progress, anchored menus, expanding search, tilted
// toasts and the liquid rating fill.
//
// Every helper follows a real state change. The state changes at once; only
// transform and opacity move. With motion off or reduced, the state change
// stays and the movement is skipped or becomes a quiet fade.

function canMove(): boolean {
  try {
    const root = typeof document !== "undefined" ? document.documentElement : null;
    if (root?.dataset?.reduceMotion === "true") {
      return false;
    }
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high);
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

const squashTimers = new WeakMap<Element, number>();

/// 1. The switch knob stretches as it slides, then lands round.
export function squashToggle(control: Element): void {
  if (!canMove()) {
    return;
  }
  const held = squashTimers.get(control);
  if (held !== undefined) {
    window.clearTimeout(held);
  }
  control.removeAttribute("data-squash");
  const element = control as HTMLElement;
  if (typeof element.offsetWidth === "number") {
    void element.offsetWidth;
  }
  control.setAttribute("data-squash", "true");
  squashTimers.set(
    control,
    window.setTimeout(() => {
      control.removeAttribute("data-squash");
      squashTimers.delete(control);
    }, 320),
  );
}

// ---------------------------------------------------------------------------
// 2. Hold to confirm: fills while pressed, drains when let go early.
// ---------------------------------------------------------------------------

export interface HoldHandle {
  /// Clear the press and any fill, without confirming.
  disarm: () => void;
}

export function holdToConfirm(
  button: HTMLElement,
  options: { onConfirm: () => void; duration?: number },
): HoldHandle {
  const duration = options.duration ?? 650;
  button.classList.add("hold-confirm");
  button.style.setProperty("--hold-ms", `${duration}ms`);
  let fill: HTMLElement | null = null;
  let timer = 0;
  let holding = false;
  let justHeld = false;

  const ensureFill = (): HTMLElement => {
    if (!fill) {
      fill = document.createElement("span");
      fill.className = "hold-confirm-fill";
      fill.setAttribute("aria-hidden", "true");
      button.prepend(fill);
    }
    return fill;
  };

  const paint = (_value: number, draining: boolean) => {
    const layer = ensureFill();
    layer.style.transition = draining
      ? `transform ${canMove() ? 180 : 0}ms cubic-bezier(0.4, 0, 1, 1)`
      : `transform ${duration}ms linear`;
    if (draining) {
      layer.style.transform = "scaleX(0)";
    } else {
      // Start the fill from zero and let it grow for the full hold.
      layer.style.transform = "scaleX(0)";
      void layer.offsetWidth;
      layer.style.transform = "scaleX(1)";
    }
  };

  const reset = () => {
    holding = false;
    if (timer) {
      window.clearTimeout(timer);
      timer = 0;
    }
    button.classList.remove("is-holding", "is-draining");
    if (fill) {
      paint(0, true);
      button.classList.add("is-draining");
      const clean = window.setTimeout(() => button.classList.remove("is-draining"), 200);
      void clean;
    }
  };

  const start = (): void => {
    if (holding) {
      return;
    }
    holding = true;
    justHeld = true;
    button.classList.remove("is-draining");
    button.classList.add("is-holding");
    paint(0, false);
    timer = window.setTimeout(() => {
      timer = 0;
      holding = false;
      button.classList.remove("is-holding", "is-draining");
      if (fill) {
        fill.style.transform = "scaleX(0)";
      }
      options.onConfirm();
    }, duration);
  };

  const drain = (): void => {
    if (!holding) {
      return;
    }
    holding = false;
    if (timer) {
      window.clearTimeout(timer);
      timer = 0;
    }
    button.classList.remove("is-holding");
    button.classList.add("is-draining");
    if (fill) {
      fill.style.transition = `transform ${canMove() ? 180 : 0}ms cubic-bezier(0.4, 0, 1, 1)`;
      fill.style.transform = "scaleX(0)";
    }
    window.setTimeout(() => button.classList.remove("is-draining"), 180);
  };

  button.addEventListener("pointerdown", (event) => {
    const pointer = event as PointerEvent;
    if (pointer.button !== undefined && pointer.button !== 0) {
      return;
    }
    if ((button as HTMLButtonElement).disabled) {
      return;
    }
    start();
  });
  button.addEventListener("pointerup", drain);
  button.addEventListener("pointercancel", drain);
  button.addEventListener("pointerleave", drain);
  button.addEventListener("click", (event) => {
    const mouse = event as MouseEvent;
    if (justHeld) {
      // The pointer gesture was handled by the press or by letting go.
      justHeld = false;
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (mouse.detail === 0) {
      // Keyboard activation still confirms with one press.
      options.onConfirm();
    }
  });

  return {
    disarm: () => {
      reset();
      button.classList.remove("hold-confirm");
      if (fill) {
        fill.remove();
        fill = null;
      }
    },
  };
}

// ---------------------------------------------------------------------------
// 3. Magnetic button: the button leans toward the cursor, the label more.
// ---------------------------------------------------------------------------

export function magnetize(element: Element | null, strength = 6): void {
  if (!element || typeof window === "undefined") {
    return;
  }
  try {
    if (typeof window.matchMedia === "function" && !window.matchMedia("(pointer: fine)").matches) {
      return;
    }
  } catch {
    // A window without matchMedia keeps its plain button.
  }
  if (!canMove()) {
    return;
  }
  const node = element as HTMLElement;
  node.classList.add("magnetic");
  // Put the label in its own span so it can lean further than the button.
  try {
    if (
      node.childNodes.length === 1 &&
      node.firstChild?.nodeType === 3
    ) {
      const label = document.createElement("span");
      label.className = "magnetic-label";
      label.textContent = node.textContent ?? "";
      node.replaceChildren(label);
    }
  } catch {
    // A stand-in element without children still moves as one piece.
  }
  const rest = () => {
    node.style.setProperty("--mag-x", "0px");
    node.style.setProperty("--mag-y", "0px");
    node.style.setProperty("--mag-label-x", "0px");
    node.style.setProperty("--mag-label-y", "0px");
  };
  node.addEventListener("pointermove", (event) => {
    const pointer = event as PointerEvent;
    if (pointer.pointerType && pointer.pointerType !== "mouse") {
      return;
    }
    const rect = node.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) {
      return;
    }
    const dx = clamp((pointer.clientX - (rect.left + rect.width / 2)) / (rect.width / 2), -1, 1);
    const dy = clamp((pointer.clientY - (rect.top + rect.height / 2)) / (rect.height / 2), -1, 1);
    node.style.setProperty("--mag-x", `${(dx * strength).toFixed(2)}px`);
    node.style.setProperty("--mag-y", `${(dy * strength * 0.6).toFixed(2)}px`);
    node.style.setProperty("--mag-label-x", `${(dx * strength * 0.9).toFixed(2)}px`);
    node.style.setProperty("--mag-label-y", `${(dy * strength * 0.5).toFixed(2)}px`);
  });
  node.addEventListener("pointerleave", rest);
  node.addEventListener("pointercancel", rest);
  node.addEventListener("blur", rest);
}

// ---------------------------------------------------------------------------
// 4. Tab pill glide: the front edge moves first and the back edge catches up.
// ---------------------------------------------------------------------------

interface PillBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface TabPill {
  element: HTMLElement;
  attach: () => void;
  moveTo: (target: Element | null, animate?: boolean) => void;
}

export function createTabPill(host: HTMLElement, existing?: HTMLElement): TabPill {
  host.classList.add("tab-strip");
  let pill = existing ?? null;
  if (!pill) {
    pill = document.createElement("span");
    pill.className = "tab-pill";
    pill.setAttribute("aria-hidden", "true");
    host.prepend(pill);
  }
  const element: HTMLElement = pill;
  let previous: PillBox | null = null;
  let frame = 0;
  let last: Element | null = null;

  const boxOf = (target: Element): PillBox | null => {
    try {
      const own = host.getBoundingClientRect();
      const box = target.getBoundingClientRect();
      if (box.width < 1 || box.height < 1) {
        return null;
      }
      return {
        left: box.left - own.left,
        top: box.top - own.top,
        width: box.width,
        height: box.height,
      };
    } catch {
      return null;
    }
  };

  const place = (box: PillBox, base: number) => {
    element.style.height = `${box.height}px`;
    element.style.top = `${box.top}px`;
    element.style.width = `${base}px`;
    element.style.transform = `translateX(${box.left}px) scaleX(${box.width / base})`;
  };

  const moveTo = (target: Element | null, animate = true) => {
    if (!target) {
      element.classList.remove("is-visible");
      host.classList.remove("is-pilled");
      return;
    }
    last = target;
    const to = boxOf(target);
    if (!to) {
      // The page may not be attached yet. Try once more on the next frame.
      if (typeof window.requestAnimationFrame === "function") {
        window.requestAnimationFrame(() => {
          if (last === target && boxOf(target)) {
            moveTo(target, false);
          }
        });
      }
      return;
    }
    element.classList.add("is-visible", "is-ready");
    host.classList.add("is-pilled");
    if (frame) {
      window.cancelAnimationFrame?.(frame);
      frame = 0;
    }
    const base = previous ? Math.max(previous.width, to.width) : to.width;
    if (!animate || !previous || !canMove()) {
      previous = to;
      place(to, base);
      return;
    }
    const from = previous;
    const movingRight = to.left + to.width / 2 >= from.left + from.width / 2;
    const fromFront = movingRight ? from.left + from.width : from.left;
    const fromBack = movingRight ? from.left : from.left + from.width;
    const toFront = movingRight ? to.left + to.width : to.left;
    const toBack = movingRight ? to.left : to.left + to.width;
    const total = 240;
    const start = performance.now();
    const step = (now: number) => {
      const p = clamp((now - start) / total, 0, 1);
      // The front edge leads in the first part; the back edge follows.
      const frontP = easeOutCubic(clamp(p / 0.68, 0, 1));
      const backP = easeInOutCubic(clamp((p - 0.18) / 0.82, 0, 1));
      const front = fromFront + (toFront - fromFront) * frontP;
      const back = fromBack + (toBack - fromBack) * backP;
      const left = Math.min(front, back);
      const width = Math.max(1, Math.abs(front - back));
      place({ left, top: to.top, width, height: to.height }, base);
      if (p < 1) {
        frame = window.requestAnimationFrame(step);
      } else {
        frame = 0;
        previous = to;
        place(to, to.width);
      }
    };
    frame = window.requestAnimationFrame(step);
  };

  const onResize = () => {
    if (last && element.isConnected) {
      moveTo(last, false);
    }
  };
  window.addEventListener("resize", onResize);

  return {
    element,
    attach: () => {
      if (element.parentElement !== host) {
        host.prepend(element);
      }
    },
    moveTo,
  };
}

// ---------------------------------------------------------------------------
// 5. Skeleton handoff: the shimmer itself reveals the content.
// ---------------------------------------------------------------------------

const handoffTimers = new WeakMap<Element, number>();

export function overlaySkeleton(host: HTMLElement, previous: Node[]): void {
  if (!canMove() || previous.length === 0) {
    return;
  }
  try {
    if (typeof document === "undefined" || typeof document.createElement !== "function") {
      return;
    }
    const cover = document.createElement("div");
    cover.className = "skeleton-handoff-cover";
    cover.setAttribute("aria-hidden", "true");
    cover.style.position = "absolute";
    cover.style.inset = "0";
    cover.style.pointerEvents = "none";
    for (const node of previous) {
      if (typeof (node as Node).cloneNode !== "function") {
        return;
      }
      cover.append(node.cloneNode(true));
    }
    if (host.className.includes("store-grid") || host.className.includes("grid")) {
      cover.style.display = "grid";
      cover.style.gridTemplateColumns = "repeat(auto-fill, minmax(240px, 1fr))";
      cover.style.gap = "var(--space-lg)";
      cover.style.alignContent = "start";
    }
    if (typeof getComputedStyle === "function" && getComputedStyle(host).position === "static") {
      host.style.position = "relative";
    }
    const sweep = document.createElement("span");
    sweep.className = "skeleton-handoff-sweep";
    sweep.setAttribute("aria-hidden", "true");
    cover.append(sweep);
    host.append(cover);
    const held = handoffTimers.get(host);
    if (held !== undefined) {
      window.clearTimeout(held);
    }
    const timer = window.setTimeout(() => {
      cover.remove();
      handoffTimers.delete(host);
    }, 560);
    handoffTimers.set(host, timer);
  } catch {
    // A stand-in element keeps the direct swap.
  }
}

/// Build the real content while the old skeleton fades out over it.
export function skeletonHandoff(host: HTMLElement, build: () => void): void {
  const previous =
    typeof host.childNodes !== "undefined" && host.childNodes !== null
      ? Array.from(host.childNodes)
      : [];
  build();
  overlaySkeleton(host, previous);
}

// ---------------------------------------------------------------------------
// 6. Button to progress: the button becomes a bar during real work, then back.
// ---------------------------------------------------------------------------

export function setButtonProgress(
  button: HTMLElement | null,
  state: "sweep" | "percent" | null,
  percent?: number | null,
): void {
  if (!button) {
    return;
  }
  const style = button.style as Partial<CSSStyleDeclaration> | undefined;
  if (!state) {
    button.removeAttribute("data-progress");
    style?.removeProperty?.("--progress");
    button.removeAttribute("aria-busy");
    return;
  }
  button.setAttribute("data-progress", state);
  button.setAttribute("aria-busy", "true");
  if (state === "percent") {
    const share = typeof percent === "number" && Number.isFinite(percent) ? clamp(percent / 100, 0, 1) : 0.08;
    style?.setProperty?.("--progress", String(share));
  } else {
    style?.removeProperty?.("--progress");
  }
}

// ---------------------------------------------------------------------------
// 7. Origin-aware menus anchor to the control that opened them.
// ---------------------------------------------------------------------------

export function anchorAt(element: HTMLElement, control: Element | null): void {
  if (!control) {
    return;
  }
  try {
    const box = control.getBoundingClientRect();
    const own = element.getBoundingClientRect();
    const x = Math.round(box.left + box.width / 2 - own.left);
    const y = Math.round(box.top + box.height / 2 - own.top);
    element.style.setProperty("--motion-origin", `${x}px ${y}px`);
  } catch {
    // A stand-in element has no box; the menu opens from its top left.
  }
}

// ---------------------------------------------------------------------------
// 8. Search expand: the icon unrolls into the field and slides aside.
// ---------------------------------------------------------------------------

export function wireSearchExpand(
  field: HTMLElement,
  input: HTMLInputElement,
  options: { collapsed?: boolean } = {},
): { open: () => void; close: () => void } {
  const toggleClass = (name: string, on: boolean) => {
    const list = field.classList;
    if (!list) return;
    if (on) list.add?.(name);
    else list.remove?.(name);
  };
  const hasClass = (name: string) => !!field.classList?.contains?.(name);
  const setOpen = (open: boolean) => {
    toggleClass("is-collapsed", !open);
    toggleClass("is-open", open);
    const button = field.querySelector?.<HTMLElement>(".search-expand-button");
    button?.setAttribute("aria-expanded", String(open));
  };
  const open = () => {
    if (hasClass("is-collapsed")) {
      setOpen(true);
    }
  };
  const close = () => {
    if (!input.value.trim()) {
      setOpen(false);
    }
  };
  if (options.collapsed !== false) {
    setOpen(false);
  } else {
    setOpen(true);
  }
  field.addEventListener("pointerdown", (event) => {
    if (!hasClass("is-collapsed")) {
      return;
    }
    const target = event.target as Element | null;
    if (target && target.closest?.("input")) {
      return;
    }
    event.preventDefault();
    setOpen(true);
    input.focus?.();
  });
  input.addEventListener("focus", open);
  input.addEventListener("blur", () => {
    window.setTimeout(close, 120);
  });
  input.addEventListener("keydown", (event) => {
    if ((event as KeyboardEvent).key === "Escape") {
      input.value = "";
      close();
    }
  });
  return { open, close };
}

// ---------------------------------------------------------------------------
// 9. Velocity tilt: a dragged toast swings with the speed of the drag.
// ---------------------------------------------------------------------------

export function tiltAngle(velocity: number): number {
  return clamp(velocity * 5.5, -11, 11);
}

export function wireToastTilt(
  note: HTMLElement,
  hooks: { onGrab: () => void; onRelease: (dismissed: boolean) => void },
): void {
  let dragging = false;
  let startX = 0;
  let dx = 0;
  let lastX = 0;
  let lastTime = 0;
  let velocity = 0;
  let pointerId: number | null = null;
  const motion = canMove();

  const apply = (x: number, angle: number) => {
    note.style.transform = `translateX(${x}px) rotate(${angle}deg)`;
  };

  if (typeof note.addEventListener !== "function") {
    return;
  }
  note.addEventListener("pointerdown", (event) => {
    const pointer = event as PointerEvent;
    if (pointer.button !== undefined && pointer.button !== 0) {
      return;
    }
    dragging = true;
    startX = pointer.clientX;
    lastX = pointer.clientX;
    lastTime = performance.now();
    velocity = 0;
    dx = 0;
    pointerId = pointer.pointerId ?? null;
    note.classList.add("is-dragging");
    try {
      if (pointerId !== null) {
        (note as HTMLElement).setPointerCapture?.(pointerId);
      }
    } catch {
      // A window without capture still gets pointer moves over the toast.
    }
    hooks.onGrab();
  });

  note.addEventListener("pointermove", (event) => {
    if (!dragging) {
      return;
    }
    const pointer = event as PointerEvent;
    const now = performance.now();
    const dt = Math.max(1, now - lastTime);
    const move = pointer.clientX - lastX;
    velocity = velocity * 0.5 + (move / dt) * 0.5;
    lastX = pointer.clientX;
    lastTime = now;
    dx = pointer.clientX - startX;
    apply(dx, motion ? tiltAngle(velocity) : 0);
  });

  const finish = (dismiss: boolean) => {
    if (!dragging) {
      return;
    }
    dragging = false;
    note.classList.remove("is-dragging");
    try {
      if (pointerId !== null) {
        (note as HTMLElement).releasePointerCapture?.(pointerId);
      }
    } catch {
      // It was not captured.
    }
    pointerId = null;
    const thrown = Math.abs(dx) > 72 || (Math.abs(velocity) > 0.55 && Math.abs(dx) > 18);
    if (dismiss || thrown) {
      note.classList.add("is-leaving");
      note.style.transform = `translateX(${dx >= 0 ? 120 : -120}%) rotate(${motion ? (dx >= 0 ? 12 : -12) : 0}deg)`;
      hooks.onRelease(true);
      return;
    }
    if (motion) {
      note.style.transition = "transform 180ms cubic-bezier(0.2, 0, 0, 1)";
    }
    note.style.transform = "";
    window.setTimeout(() => {
      note.style.transition = "";
    }, 200);
    hooks.onRelease(false);
  };

  note.addEventListener("pointerup", () => finish(false));
  note.addEventListener("pointercancel", () => finish(false));
}

// ---------------------------------------------------------------------------
// Second set: ink wipe, odometer, decode, drag lift, swipe, check, carousel,
// delete collapse.
// ---------------------------------------------------------------------------

/// 1. The new theme blooms from the control like ink. The theme itself is
/// already applied, so the state is correct at once and nothing flashes back.
export function inkWipe(origin: Element | null): void {
  if (!canMove() || !origin || typeof document === "undefined") {
    return;
  }
  try {
    const box = origin.getBoundingClientRect();
    const ink = document.createElement("span");
    ink.className = "theme-ink";
    ink.setAttribute("aria-hidden", "true");
    ink.style.left = `${Math.round(box.left + box.width / 2)}px`;
    ink.style.top = `${Math.round(box.top + box.height / 2)}px`;
    document.body.append(ink);
    window.setTimeout(() => ink.remove(), 560);
  } catch {
    // A window without a box still gets the theme at once.
  }
}

/// 2. Each digit rolls into its new place. Other characters stay still.
const odoValues = new WeakMap<Element, string>();

export function setOdometer(element: HTMLElement, text: string, rollIn = false): void {
  const previous = odoValues.get(element) ?? (rollIn ? "0".repeat(text.length) : "");
  odoValues.set(element, text);
  if (
    !canMove() ||
    !element.replaceChildren ||
    previous === text ||
    previous.length !== text.length ||
    !/\d/.test(text)
  ) {
    element.textContent = text;
    return;
  }
  element.textContent = "";
  let roll = 0;
  for (let index = 0; index < text.length; index += 1) {
    const next = text[index] ?? "";
    const old = previous[index] ?? "";
    if (next === old || !/\d/.test(next)) {
      element.append(document.createTextNode(next));
      continue;
    }
    const digit = document.createElement("span");
    digit.className = "odo";
    const track = document.createElement("span");
    track.className = "odo-track";
    const from = document.createElement("span");
    from.className = "odo-char";
    from.textContent = old;
    const to = document.createElement("span");
    to.className = "odo-char";
    to.textContent = next;
    track.append(from, to);
    digit.append(track);
    element.append(digit);
    roll += 1;
    const delay = roll * 22;
    track.style.transitionDelay = `${delay}ms`;
    digit.style.minWidth = "0.62em";
    window.requestAnimationFrame?.(() => {
      track.classList.add("is-rolling");
      track.style.transform = "translateY(-50%)";
    });
  }
}

/// 3. Letters scramble, then resolve into the final words. Runs once on an
/// element, after the real content is already known.
const decoded = new WeakSet<Element>();
const decodedTexts = new Set<string>();

export function decodeText(element: HTMLElement, text: string): void {
  if (!text || decoded.has(element) || decodedTexts.has(text)) {
    if (text) {
      element.textContent = text;
    }
    return;
  }
  decoded.add(element);
  decodedTexts.add(text);
  element.setAttribute("aria-label", text);
  odoValues.set(element, text);
  if (!canMove()) {
    element.textContent = text;
    return;
  }
  const glyphs = "ABCDEFGHIJKLMNOPQRSTUVWXYZ#%&+=";
  let frame = 0;
  const total = 10;
  const paint = () => {
    if (frame >= total) {
      element.textContent = text;
      return;
    }
    const settled = Math.floor((frame / total) * text.length);
    let out = "";
    for (let index = 0; index < text.length; index += 1) {
      const char = text[index] ?? "";
      if (index < settled || /\s/.test(char)) {
        out += char;
      } else {
        out += glyphs[(index * 7 + frame * 3) % glyphs.length] ?? "?";
      }
    }
    element.textContent = out;
    frame += 1;
    const timer = window.setTimeout(paint, 38);
    odoValues.set(element, text);
    void timer;
  };
  paint();
}

/// 4. Touch drag lift for library cards: the card rises and its neighbours
/// part while a long press is held.
export function wireDragLift(card: HTMLElement): void {
  let timer = 0;
  let lifted = false;
  let fromX = 0;
  let fromY = 0;
  const drop = () => {
    window.clearTimeout(timer);
    if (!lifted) {
      return;
    }
    lifted = false;
    card.classList.remove("is-lifted");
    const host = card.closest?.(".list, .grid, .row-of-books");
    host?.classList.remove("has-lift");
    let prev = card.previousElementSibling;
    let next = card.nextElementSibling;
    prev?.classList.remove("lift-parted-up");
    next?.classList.remove("lift-parted-down");
    prev = null;
    next = null;
  };
  if (typeof card.addEventListener !== "function") {
    return;
  }
  card.addEventListener("pointerdown", (event) => {
    const pointer = event as PointerEvent;
    if (pointer.pointerType === "mouse") {
      return;
    }
    fromX = pointer.clientX;
    fromY = pointer.clientY;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (!canMove()) {
        return;
      }
      lifted = true;
      card.classList.add("is-lifted");
      const host = card.closest?.(".list, .grid, .row-of-books");
      host?.classList.add("has-lift");
      card.previousElementSibling?.classList.add("lift-parted-up");
      card.nextElementSibling?.classList.add("lift-parted-down");
    }, 180);
  });
  card.addEventListener("pointermove", (event) => {
    const pointer = event as PointerEvent;
    if (Math.hypot(pointer.clientX - fromX, pointer.clientY - fromY) > 12) {
      drop();
    }
  });
  card.addEventListener("pointerup", drop);
  card.addEventListener("pointercancel", drop);
  card.addEventListener("pointerleave", drop);
}

/// 6. Stacked toasts pile up; the stack is expanded with a class.
export function wireToastStack(stack: HTMLElement): void {
  if (stack.dataset.stackWired === "true") {
    return;
  }
  stack.dataset.stackWired = "true";
  stack.addEventListener("pointerdown", () => {
    stack.classList.add("is-expanded");
    window.setTimeout(() => stack.classList.remove("is-expanded"), 2400);
  });
}

export function countToastStack(stack: HTMLElement): void {
  const count = stack.querySelectorAll(".ctl-toast:not(.is-leaving)").length;
  stack.dataset.count = String(count);
  stack.classList.toggle("is-piled", count > 1);
}

/// 7. Swipe actions for touch rows: the row moves and the real action
/// stretches in behind it. A mouse row keeps its normal click.
export interface SwipeAction {
  label: string;
  danger?: boolean;
  run: () => void;
}

export function wireSwipe(host: HTMLElement, row: HTMLElement, actions: SwipeAction[]): void {
  if (!host || !row || actions.length === 0) {
    return;
  }
  host.classList.add("swipe-host");
  const layer = document.createElement("div");
  layer.className = "swipe-actions";
  for (const action of actions) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `swipe-action${action.danger ? " is-danger" : ""}`;
    button.textContent = action.label;
    button.addEventListener("click", () => {
      close(false);
      action.run();
    });
    layer.append(button);
  }
  host.insertBefore(layer, row);
  const width = Math.min(112, Math.max(78, actions.length * 82));
  let startX = 0;
  let startY = 0;
  let baseX = 0;
  let dx = 0;
  let swiping = false;
  let suppress = false;
  const set = (p: number) => {
    host.style.setProperty("--swipe", String(clamp(p, 0, 1)));
    host.style.setProperty("--swipe-w", `${width}px`);
  };
  const close = (animate = true) => {
    host.classList.remove("is-open", "is-dragging");
    host.classList.toggle("no-swipe-motion", !animate);
    set(0);
    window.setTimeout(() => host.classList.remove("no-swipe-motion"), 180);
  };
  set(0);
  row.addEventListener("pointerdown", (event) => {
    const pointer = event as PointerEvent;
    if (pointer.pointerType === "mouse" || pointer.pointerType === "pen") {
      return;
    }
    startX = pointer.clientX;
    startY = pointer.clientY;
    baseX = host.classList.contains("is-open") ? -width : 0;
    dx = baseX;
    swiping = false;
    suppress = false;
  });
  row.addEventListener("pointermove", (event) => {
    const pointer = event as PointerEvent;
    if (pointer.pointerType === "mouse" || pointer.pointerType === "pen") {
      return;
    }
    const moveX = pointer.clientX - startX;
    const moveY = pointer.clientY - startY;
    if (!swiping) {
      if (Math.abs(moveX) < 8 || Math.abs(moveY) > Math.abs(moveX)) {
        return;
      }
      swiping = true;
      host.classList.add("is-dragging");
    }
    dx = clamp(baseX + moveX, -width, 0);
    suppress = true;
    set(-dx / width);
  });
  const finish = () => {
    if (!swiping) {
      return;
    }
    swiping = false;
    host.classList.remove("is-dragging");
    const open = -dx > width * 0.36;
    host.classList.toggle("is-open", open);
    set(open ? 1 : 0);
    window.setTimeout(() => {
      suppress = false;
    }, 60);
  };
  row.addEventListener("pointerup", finish);
  row.addEventListener("pointercancel", () => {
    swiping = false;
    host.classList.remove("is-dragging");
    if (host.classList.contains("is-open")) {
      set(1);
    } else {
      set(0);
    }
  });
  row.addEventListener(
    "click",
    (event) => {
      if (suppress) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (host.classList.contains("is-open")) {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    },
    true,
  );
}

/// 8. Saved confirmations draw a circle and a tick. The state is already
/// saved; only the mark draws itself.
export function markSaved(element: HTMLElement, text: string): void {
  element.replaceChildren();
  const mark = document.createElement("span");
  mark.className = "check-draw";
  mark.setAttribute("aria-hidden", "true");
  const ring = document.createElement("span");
  ring.className = "check-ring";
  const tick = document.createElement("span");
  tick.className = "check-tick";
  tick.append(document.createElement("span"), document.createElement("span"));
  mark.append(ring, tick);
  element.append(mark, document.createTextNode(text));
}

/// 9. Horizontal cover row depth: the card at the leading edge is sharp, the
/// side cards step back and blur. The first card starts sharp at rest, and the
/// last card turns sharp when the row reaches its end.
export function wireCarouselDepth(row: HTMLElement): void {
  if (!row || !canMove()) {
    return;
  }
  let frame = 0;
  const paint = () => {
    frame = 0;
    const cards = Array.from(row.children) as HTMLElement[];
    if (cards.length < 2) {
      return;
    }
    const own = row.getBoundingClientRect();
    if (!own.width || row.scrollWidth <= row.clientWidth + 4) {
      for (const card of cards) {
        card.style.transform = "";
        card.style.filter = "";
        card.style.opacity = "";
      }
      return;
    }
    const style = typeof getComputedStyle === "function" ? getComputedStyle(row) : null;
    const rtl = style?.direction === "rtl";
    const padStart = parseFloat((rtl ? style?.paddingRight : style?.paddingLeft) ?? "") || 0;
    const boxes = cards.map((card) => card.getBoundingClientRect());
    const centres = boxes.map((box) => box.left + box.width / 2);
    const halfCard = (cards[0]!.offsetWidth || boxes[0]!.width) / 2;
    const anchor = rtl ? own.right - padStart - halfCard : own.left + padStart + halfCard;
    const maxScroll = Math.max(0, row.scrollWidth - row.clientWidth);
    const atEnd = maxScroll > 0 && row.scrollLeft >= maxScroll - 2;
    let active = cards.length - 1;
    if (!atEnd) {
      let best = Infinity;
      for (let index = 0; index < centres.length; index += 1) {
        const gap = Math.abs(centres[index]! - anchor);
        if (gap < best) {
          best = gap;
          active = index;
        }
      }
    }
    const focus = centres[active]!;
    for (let index = 0; index < cards.length; index += 1) {
      const card = cards[index]!;
      const distance = clamp(Math.abs(centres[index]! - focus) / (own.width / 2), 0, 1);
      const eased = distance * distance;
      card.style.transform = `scale(${(1 - eased * 0.1).toFixed(3)})`;
      card.style.filter = `blur(${(eased * 1.6).toFixed(2)}px)`;
      card.style.opacity = `${(1 - eased * 0.22).toFixed(3)}`;
    }
  };
  const schedule = () => {
    if (frame || typeof window.requestAnimationFrame !== "function") {
      return;
    }
    frame = window.requestAnimationFrame(paint);
  };
  row.classList.add("is-carousel");
  row.addEventListener("scroll", schedule, { passive: true });
  window.addEventListener("resize", schedule);
  schedule();
  paint();
}

/// 10. A deleted row folds away and the list closes the gap after it.
export function collapseRow(element: Element | null, done: () => void): void {
  const node = element as HTMLElement | null;
  if (!node || !canMove() || !node.classList) {
    done();
    return;
  }
  try {
    node.classList.add("is-collapsing");
    window.setTimeout(() => {
      node.classList.add("is-collapsed");
      done();
    }, 190);
  } catch {
    done();
  }
}
