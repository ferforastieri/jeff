/**
 * Every mobile sheet follows the finger: drag its head (or the grabber over
 * it) down, and it slides down before closing. Dragging back up restores it.
 */
export function installSheetSwipe(): void {
  if (typeof window === "undefined") return;

  const isMobile = () => window.matchMedia("(max-width: 900px)").matches;
  const CLOSE_AFTER = 180;
  let gesture: { x: number; y: number; sheet: HTMLElement; close: HTMLButtonElement | null } | null = null;
  let closing = false;

  const onStart = (event: TouchEvent) => {
    if (closing || !isMobile()) return;
    const touch = event.touches[0];
    const target = event.target as Element | null;
    if (!touch || !target) return;
    if (target.closest("input, textarea, select, [contenteditable='true']")) return;

    const dialog = target.closest<HTMLElement>(".ac-dialog, .bot-browser-mobile");
    const tool = document.querySelector(".m-sheet-grabber") ? target.closest<HTMLElement>(".m-screen") : null;
    const sheet = dialog ?? tool;
    if (!sheet) return;

    const head = target.closest(
      ".ac-dialog__head, .bot-browser-mobile__head, .m-header",
    );
    // The grabber sits on the sheet itself; the rest of the drag lives on the head.
    if (!head && target !== sheet) return;

    gesture = {
      x: touch.clientX,
      y: touch.clientY,
      sheet,
      close: sheet.querySelector<HTMLButtonElement>(
        ".ac-dialog__close button, .bot-browser-mobile__close, .m-header__back",
      ),
    };
    sheet.style.willChange = "translate";
    sheet.style.transition = "none";
  };

  const onMove = (event: TouchEvent) => {
    if (!gesture) return;
    const touch = event.touches[0];
    if (!touch) return;
    const dy = Math.max(0, touch.clientY - gesture.y);
    if (dy <= 0) return;
    event.preventDefault();
    gesture.sheet.style.translate = `0 ${dy}px`;
  };

  const finish = (close: boolean) => {
    const current = gesture;
    gesture = null;
    if (!current) return;
    const { sheet } = current;
    sheet.style.transition = `translate ${CLOSE_AFTER}ms cubic-bezier(0.22, 0.8, 0.24, 1)`;
    if (!close) {
      sheet.style.translate = "";
      window.setTimeout(() => {
        sheet.style.willChange = "";
      }, CLOSE_AFTER);
      return;
    }
    closing = true;
    sheet.style.translate = "0 100%";
    window.setTimeout(() => {
      current.close?.click();
      sheet.style.willChange = "";
      closing = false;
    }, CLOSE_AFTER);
  };

  const onEnd = (event: TouchEvent) => {
    if (!gesture) return;
    const touch = event.changedTouches[0];
    if (!touch) {
      finish(false);
      return;
    }
    const dy = touch.clientY - gesture.y;
    const dx = touch.clientX - gesture.x;
    finish(dy > 90 && Math.abs(dx) < 70);
  };

  document.addEventListener("touchstart", onStart, { passive: true });
  document.addEventListener("touchmove", onMove, { passive: false });
  document.addEventListener("touchend", onEnd, { passive: true });
  document.addEventListener("touchcancel", () => finish(false), { passive: true });
}
