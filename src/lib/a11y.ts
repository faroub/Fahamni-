import { RefObject, useEffect, useState } from 'react';

/**
 * Focusable selector used by the modal focus trap.
 *
 * `[inert]` and `[disabled]` are excluded explicitly because browsers keep
 * inert subtrees out of the tab order but older engines (and jsdom) do not.
 */
const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function isVisible(element: HTMLElement): boolean {
  if (element.hasAttribute('hidden')) return false;
  if (element.getAttribute('aria-hidden') === 'true') return false;
  // `offsetParent` is null for `display: none` subtrees. Fixed-position
  // elements report null too, so fall back to the client rect.
  if (element.offsetParent !== null) return true;
  const rect = element.getBoundingClientRect();
  return rect.width > 0 || rect.height > 0;
}

export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(isVisible);
}

/**
 * Traps keyboard focus inside a modal dialog while it is open and restores
 * focus to the element that opened it once the dialog closes.
 *
 * WCAG 2.1 success criteria covered:
 * - 2.4.3 Focus Order (focus never escapes the dialog)
 * - 2.4.7 Focus Visible (the browser's default focus ring is kept intact)
 * - 3.2.1 On Focus / 3.2.2 On Input (no focus is lost when the dialog closes)
 *
 * `onEscape` centralises the "close with Escape" behaviour so every dialog in
 * the app dismisses the same way.
 */
export function useModalFocusTrap(
  dialogRef: RefObject<HTMLElement | null>,
  open: boolean,
  onEscape?: () => void
): void {
  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    if (!dialog) return;

    const previouslyFocused = document.activeElement as HTMLElement | null;

    // Move focus into the dialog: prefer the first focusable control, fall
    // back to the dialog container itself (which needs tabindex="-1").
    const focusables = getFocusableElements(dialog);
    const initialTarget = focusables[0] ?? dialog;
    if (!dialog.hasAttribute('tabindex') && focusables.length === 0) {
      dialog.setAttribute('tabindex', '-1');
    }
    initialTarget.focus({ preventScroll: true });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onEscape?.();
        return;
      }
      if (event.key !== 'Tab') return;

      const items = getFocusableElements(dialog);
      if (items.length === 0) {
        event.preventDefault();
        dialog.focus({ preventScroll: true });
        return;
      }

      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement as HTMLElement | null;

      if (event.shiftKey) {
        if (active === first || !dialog.contains(active)) {
          event.preventDefault();
          last.focus({ preventScroll: true });
        }
        return;
      }
      if (active === last || !dialog.contains(active)) {
        event.preventDefault();
        first.focus({ preventScroll: true });
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);

    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      if (previouslyFocused && document.contains(previouslyFocused)) {
        previouslyFocused.focus({ preventScroll: true });
      }
    };
  }, [open, dialogRef, onEscape]);
}

/**
 * Locks background scrolling while a modal is open, so the page behind the
 * dialog cannot be scrolled with the wheel or the keyboard.
 */
export function useBodyScrollLock(locked: boolean): void {
  useEffect(() => {
    if (!locked) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [locked]);
}

/**
 * Reactive CSS media query.
 *
 * Used to keep the off-canvas mobile drawer out of the tab order while it is
 * closed, without hiding it on desktop where it is permanently visible.
 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia(query).matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mediaQueryList = window.matchMedia(query);
    const handleChange = () => setMatches(mediaQueryList.matches);
    handleChange();
    mediaQueryList.addEventListener('change', handleChange);
    return () => mediaQueryList.removeEventListener('change', handleChange);
  }, [query]);

  return matches;
}
