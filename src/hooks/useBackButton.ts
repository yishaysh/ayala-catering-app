
import { MutableRefObject, useEffect, useRef } from 'react';

/**
 * Shared history-stack back-button manager for stacked modals, drawers, and overlays.
 *
 * How it works:
 * - Stack: A single module-level ordered stack tracks all currently open layers, backed by
 *   one shared window `popstate` listener. Each open layer pushes exactly one history entry
 *   with a unique `modalOpen` token while preserving any existing `history.state` fields.
 * - Real Back press: `popstate` pops ONLY the top-most stack entry and invokes its `onClose`.
 *   Because the entry is already removed from the stack, React's subsequent effect cleanup
 *   will not call `history.back()`.
 * - Programmatic close & StrictMode reuse: When a layer closes via UI or unmounts while open,
 *   cleanup marks the entry `pendingRemove = true` and defers removal + `history.back()` to a
 *   microtask. If React 18 StrictMode immediately remounts the same hook instance (`instanceId`)
 *   before the microtask drains, `pendingRemove` is cleared and the existing history entry is
 *   reused (yielding 1 pushed entry and 0 extra `history.back()` calls).
 * - Programmatic-back guard: Before calling `window.history.back()`, `pendingProgrammaticBacks`
 *   is incremented so the resulting asynchronous `popstate` event is ignored and never closes
 *   an underlying modal.
 */

interface BackButtonEntry {
    id: string;
    instanceId: string;
    onCloseRef: MutableRefObject<() => void>;
    pendingRemove: boolean;
}

const stack: BackButtonEntry[] = [];
let listenerAttached = false;
let pendingProgrammaticBacks = 0;
let nextId = 1;

const handlePopState = (_event: PopStateEvent) => {
    if (pendingProgrammaticBacks > 0) {
        pendingProgrammaticBacks -= 1;
        return;
    }

    const top = stack.pop();
    if (top) {
        top.onCloseRef.current();
    }
};

const ensureListenerAttached = () => {
    if (!listenerAttached && typeof window !== 'undefined') {
        window.addEventListener('popstate', handlePopState);
        listenerAttached = true;
    }
};

export const resetBackButtonStackForTest = () => {
    for (const entry of stack) {
        entry.pendingRemove = false;
    }
    stack.length = 0;
    pendingProgrammaticBacks = 0;
    if (listenerAttached && typeof window !== 'undefined') {
        window.removeEventListener('popstate', handlePopState);
        listenerAttached = false;
    }
};

export const getBackButtonStackSize = () => stack.length;

export const useBackButton = (isOpen: boolean, onClose: () => void) => {
    // Keep latest callback without re-running the history effect
    const onCloseRef = useRef(onClose);
    const instanceIdRef = useRef<string>('');

    if (!instanceIdRef.current) {
        instanceIdRef.current = `back-btn-inst-${nextId++}`;
    }

    useEffect(() => {
        onCloseRef.current = onClose;
    }, [onClose]);

    useEffect(() => {
        if (!isOpen || typeof window === 'undefined') return;

        ensureListenerAttached();

        const instanceId = instanceIdRef.current;
        // Reuse pending-removal entry if React 18 StrictMode immediately remounted this hook
        let entry = stack.find((item) => item.instanceId === instanceId && item.pendingRemove);

        if (entry) {
            entry.pendingRemove = false;
            entry.onCloseRef = onCloseRef;
        } else {
            const stateId = `modal-${nextId++}-${Math.random().toString(36).slice(2, 8)}`;
            const existingState =
                window.history.state && typeof window.history.state === 'object'
                    ? window.history.state
                    : {};
            window.history.pushState(
                { ...existingState, modalOpen: stateId },
                '',
                window.location.href
            );

            entry = {
                id: stateId,
                instanceId,
                onCloseRef,
                pendingRemove: false,
            };
            stack.push(entry);
        }

        const activeEntry = entry;

        return () => {
            if (!stack.includes(activeEntry)) {
                return;
            }

            activeEntry.pendingRemove = true;

            queueMicrotask(() => {
                if (!activeEntry.pendingRemove) {
                    return;
                }

                const idx = stack.indexOf(activeEntry);
                if (idx === -1) {
                    return;
                }

                stack.splice(idx, 1);

                if (window.history.state?.modalOpen === activeEntry.id) {
                    pendingProgrammaticBacks += 1;
                    window.history.back();
                }
            });
        };
    }, [isOpen]);
};
