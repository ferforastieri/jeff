/**
 * Every mobile dialog is a bottom sheet: dragging its head (or the grabber
 * over it) down closes it, the same gesture as the native sheets.
 */
export function installSheetSwipe(): void {
  if (typeof window === "undefined") return;

  let start: { x: number; y: number; dialog: Element } | null = null;
  const isMobile = () => window.matchMedia("(max-width: 900px)").matches;

  const onStart = (event: TouchEvent) => {
    start = null;
    if (!isMobile()) return;
    const touch = event.touches[0];
    const target = event.target as Element | null;
    if (!touch || !target) return;
    if (target.closest("input, textarea, select, [contenteditable='true']")) return;

    const dialog = target.closest(".ac-dialog, .bot-browser-mobile");
    if (!dialog) return;
    const head =
      target.closest(".ac-dialog__head") ??
      target.closest(".bot-browser-mobile__head");
    // The grabber sits on the sheet itself; the rest of the drag lives on the head.
    if (!head && target !== dialog) return;
    start = { x: touch.clientX, y: touch.clientY, dialog };
  };

  const onEnd = (event: TouchEvent) => {
    const gesture = start;
    start = null;
    if (!gesture) return;
    const touch = event.changedTouches[0];
    if (!touch) return;
    const dx = touch.clientX - gesture.x;
    const dy = touch.clientY - gesture.y;
    if (dy < 80 || Math.abs(dx) > 70) return;

    const close = gesture.dialog.querySelector<HTMLButtonElement>(
      ".ac-dialog__close button, .bot-browser-mobile__close",
    );
    if (close) {
      close.click();
      return;
    }
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  };

  document.addEventListener("touchstart", onStart, { passive: true });
  document.addEventListener("touchend", onEnd, { passive: true });
}
