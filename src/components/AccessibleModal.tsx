// Shared accessible portaled modal dialog with focus trap, Escape/backdrop close, and focus restoration.

import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useBackButton } from '../hooks/useBackButton.js';

interface AccessibleModalProps {
  isOpen: boolean;
  onClose: () => void;
  titleId?: string;
  ariaLabel?: string;
  closeLabel?: string;
  dir?: 'rtl' | 'ltr';
  overlayClassName?: string;
  contentClassName?: string;
  children: React.ReactNode;
  showCloseButton?: boolean;
  initialFocus?: 'first-field' | 'container' | 'title';
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"]), video[controls]';

// Module-level stack for nested/stacked modals (ref-counted scroll lock + top-most key handling)
const openModalStack: string[] = [];
let savedBodyOverflow: string | null = null;
let nextModalInstanceId = 1;

const isFocusableNotInert = (el: HTMLElement): boolean =>
  !el.closest('[inert]') && !el.closest('[aria-hidden="true"]');

export const AccessibleModal: React.FC<AccessibleModalProps> = ({
  isOpen,
  onClose,
  titleId,
  ariaLabel,
  closeLabel = 'Close',
  dir = 'rtl',
  overlayClassName = 'bg-black/70 backdrop-blur-sm p-4',
  contentClassName = 'bg-themeCardBg rounded-2xl max-w-lg w-full shadow-2xl border border-themeText/15 relative',
  children,
  showCloseButton = true,
  initialFocus = 'first-field',
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const initialFocusRef = useRef(initialFocus);
  const titleIdRef = useRef(titleId);

  initialFocusRef.current = initialFocus;
  titleIdRef.current = titleId;

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useBackButton(isOpen, onClose);

  // Sync visual viewport height to --modal-vvh so modals stay above mobile soft keyboards
  useEffect(() => {
    if (!isOpen || typeof window === 'undefined' || !window.visualViewport) return;
    const vv = window.visualViewport;
    const root = containerRef.current;
    if (!root) return;

    const syncViewportHeight = () => {
      if (containerRef.current) {
        containerRef.current.style.setProperty('--modal-vvh', `${vv.height}px`);
      }
    };

    syncViewportHeight();
    vv.addEventListener('resize', syncViewportHeight);
    return () => {
      vv.removeEventListener('resize', syncViewportHeight);
      root.style.removeProperty('--modal-vvh');
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;

    const modalId = `accessible-modal-${nextModalInstanceId++}`;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    if (openModalStack.length === 0) {
      savedBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }
    openModalStack.push(modalId);

    const focusFirst = () => {
      if (openModalStack[openModalStack.length - 1] !== modalId) return;
      const root = containerRef.current;
      if (!root) return;
      if (root.contains(document.activeElement) && document.activeElement !== root) {
        return;
      }

      const focusMode = initialFocusRef.current;
      if (focusMode === 'title') {
        const currentTitleId = titleIdRef.current;
        const titleEl = currentTitleId
          ? Array.from(root.querySelectorAll<HTMLElement>('[id]')).find(
              (el) => el.id === currentTitleId && isFocusableNotInert(el)
            )
          : null;
        if (titleEl) {
          titleEl.focus({ preventScroll: true });
        } else {
          root.focus({ preventScroll: true });
        }
        return;
      }

      if (focusMode === 'container') {
        root.focus({ preventScroll: true });
        return;
      }

      const preferredTarget =
        Array.from(
          root.querySelectorAll<HTMLElement>('[autofocus], [data-autofocus="true"]')
        ).find(isFocusableNotInert) ||
        Array.from(
          root.querySelectorAll<HTMLElement>(
            'input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled])'
          )
        ).find(isFocusableNotInert);
      if (preferredTarget) {
        preferredTarget.focus();
        return;
      }
      const focusables = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        isFocusableNotInert
      );
      if (focusables.length > 0) {
        focusables[0].focus();
      } else {
        root.focus();
      }
    };
    const timer = window.setTimeout(focusFirst, 10);

    const handleKeyDown = (e: KeyboardEvent) => {
      // Only the top-most modal in the stack handles Escape and Tab focus trapping
      if (openModalStack[openModalStack.length - 1] !== modalId) {
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab') return;

      const root = containerRef.current;
      if (!root) return;
      const focusables = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (el) =>
          isFocusableNotInert(el) &&
          (el.offsetParent !== null || el === document.activeElement)
      );
      if (focusables.length === 0) {
        e.preventDefault();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey) {
        if (document.activeElement === first || !root.contains(document.activeElement)) {
          e.preventDefault();
          last.focus();
        }
      } else {
        if (document.activeElement === last || !root.contains(document.activeElement)) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('keydown', handleKeyDown, true);
      const idx = openModalStack.indexOf(modalId);
      if (idx !== -1) {
        openModalStack.splice(idx, 1);
      }
      if (openModalStack.length === 0 && savedBodyOverflow !== null) {
        document.body.style.overflow = savedBodyOverflow;
        savedBodyOverflow = null;
      }
      if (previousFocusRef.current && document.contains(previousFocusRef.current)) {
        previousFocusRef.current.focus();
      }
    };
  }, [isOpen]);

  if (!isOpen || typeof document === 'undefined') return null;

  const hasCustomZIndex = /(?:^|\s)!?z-/.test(overlayClassName);
  const overlayZClass = hasCustomZIndex ? '' : 'z-[1000] ';

  return createPortal(
    <div
      className={`fixed inset-0 ${overlayZClass}flex items-center justify-center ${overlayClassName}`}
      dir={dir}
      onClick={onClose}
      role="presentation"
    >
      <div
        ref={containerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-label={!titleId ? ariaLabel : undefined}
        tabIndex={-1}
        className={contentClassName}
        onClick={(e) => e.stopPropagation()}
      >
        {showCloseButton && (
          <button
            type="button"
            onClick={onClose}
            aria-label={closeLabel}
            className="absolute top-3 end-3 z-20 p-2 rounded-full bg-themeCardBg/90 text-themeText hover:bg-themeText/10 border border-themeText/15 shadow-sm transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-themePrimary"
          >
            <X size={20} />
          </button>
        )}
        {children}
      </div>
    </div>,
    document.body
  );
};
