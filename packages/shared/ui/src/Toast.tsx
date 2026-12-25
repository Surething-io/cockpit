'use client';

import { useState, useEffect, useCallback, createContext, useContext, ReactNode } from 'react';
import i18n from '@cockpit/shared-i18n';
import { isImeKey } from './imeKey';

// toast() and confirm() build their DOM by hand. Text from the caller (error messages, file and
// group names) is only ever set as textContent: this page can run shell commands, so markup in
// a message must stay text.

// Migrated from src/components/shared/Toast.tsx.
// Translatable defaults inside confirm() come from the shared i18n
// dictionary at @cockpit/shared-i18n. The host's app/I18nProvider drives
// the language; this primitive just reads from i18n.t() like any other
// consumer.

interface Toast {
  id: string;
  message: string;
  type: 'success' | 'error' | 'info';
}

interface ToastContextType {
  showToast: (message: string, type?: Toast['type']) => void;
}

const ToastContext = createContext<ToastContextType | null>(null);

export function useToast() {
  const context = useContext(ToastContext);
  if (!context) {
    throw new Error('useToast must be used within a ToastProvider');
  }
  return context;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);

  const showToast = useCallback((message: string, type: Toast['type'] = 'success') => {
    const id = `toast-${Date.now()}`;
    setToasts(prev => [...prev, { id, message, type }]);
  }, []);

  const removeToast = useCallback((id: string) => {
    setToasts(prev => prev.filter(t => t.id !== id));
  }, []);

  return (
    <ToastContext.Provider value={{ showToast }}>
      {children}
      <ToastContainer toasts={toasts} onRemove={removeToast} />
    </ToastContext.Provider>
  );
}

function ToastContainer({ toasts, onRemove }: { toasts: Toast[]; onRemove: (id: string) => void }) {
  return (
    <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[100] flex flex-col items-center gap-2 max-w-[26rem]">
      {toasts.map(toast => (
        <ToastItem key={toast.id} toast={toast} onRemove={onRemove} />
      ))}
    </div>
  );
}

function ToastItem({ toast, onRemove }: { toast: Toast; onRemove: (id: string) => void }) {
  useEffect(() => {
    const timer = setTimeout(() => {
      onRemove(toast.id);
    }, 3000);
    return () => clearTimeout(timer);
  }, [toast.id, onRemove]);

  const bgColor = {
    success: 'bg-green-9',
    error: 'bg-red-9',
    info: 'bg-brand',
  }[toast.type];

  const icon = {
    success: (
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
      </svg>
    ),
    error: (
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
      </svg>
    ),
    info: (
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
      </svg>
    ),
  }[toast.type];

  return (
    <div
      className={`${bgColor} text-white px-4 py-3 rounded-lg shadow-lv2 flex items-center gap-3 min-w-[200px] animate-slide-in`}
      style={{
        animation: 'slideIn 0.3s ease-out',
      }}
    >
      {icon}
      <span className="text-sm">{toast.message}</span>
      <button
        onClick={() => onRemove(toast.id)}
        className="ml-auto p-1 hover:bg-white/20 rounded transition-colors"
      >
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
        </svg>
      </button>
    </div>
  );
}

// ============================================
// confirm() - Custom confirm dialog (replaces window.confirm)
// ============================================

let confirmCount = 0;

export function confirm(message: string, options?: {
  title?: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
}): Promise<boolean> {
  const {
    title = i18n.t('confirm.title', { defaultValue: 'Confirm' }),
    confirmText = i18n.t('confirm.ok', { defaultValue: 'OK' }),
    cancelText = i18n.t('confirm.cancel', { defaultValue: 'Cancel' }),
    danger = false,
  } = options || {};

  return new Promise((resolve) => {
    const opener = document.activeElement;
    const openerHadRing = opener instanceof HTMLElement && opener.matches(':focus-visible');

    // A native modal: the browser keeps the page behind out of reach (focus, Tab, clicks, the
    // screen reader) and gives the focus back. Dialog.tsx cannot use one: it belongs to a
    // panel, and this covers the whole window.
    const overlay = document.createElement('dialog');
    const id = `confirm-${++confirmCount}`;
    overlay.setAttribute('role', 'alertdialog');
    overlay.setAttribute('aria-labelledby', `${id}-title`);
    overlay.setAttribute('aria-describedby', `${id}-message`);
    overlay.className = 'fixed inset-0 m-0 flex h-full max-h-none w-full max-w-none items-center justify-center bg-scrim p-0 backdrop:bg-transparent focus:outline-none';
    overlay.style.animation = 'confirmFadeIn 0.15s ease-out';

    const confirmBtnClass = danger
      ? 'bg-red-9 hover:bg-red-10 text-white'
      : 'bg-brand hover:bg-brand/90 text-white';
    overlay.innerHTML = `
      <div class="relative bg-card border border-border rounded-xl shadow-lv3 p-6 max-w-sm w-full mx-4" style="animation: confirmScaleIn 0.15s ease-out">
        <div id="${id}-title" class="text-base font-medium text-foreground mb-2"></div>
        <div id="${id}-message" class="text-sm text-muted-foreground mb-6 wrap-anywhere"></div>
        <div class="flex justify-end gap-3">
          <button type="button" data-action="cancel" class="px-4 py-2 text-sm rounded-lg border border-border text-foreground hover:bg-hover transition-colors"></button>
          <button type="button" data-action="confirm" class="px-4 py-2 text-sm rounded-lg ${confirmBtnClass} transition-colors"></button>
        </div>
      </div>
    `;
    const cancelButton = overlay.querySelector<HTMLButtonElement>('[data-action="cancel"]')!;
    const confirmButton = overlay.querySelector<HTMLButtonElement>('[data-action="confirm"]')!;
    overlay.querySelector(`#${id}-title`)!.textContent = title;
    overlay.querySelector(`#${id}-message`)!.textContent = message;
    cancelButton.textContent = cancelText;
    confirmButton.textContent = confirmText;

    // The answer is the first one given; the box stays modal, and keeps its keys, until it is gone.
    let answered = false;
    const answer = (result: boolean) => {
      if (answered) return;
      answered = true;
      overlay.style.animation = 'confirmFadeOut 0.12s ease-in forwards';
      // A timer, not animationend: that never comes in a frame that is hidden meanwhile.
      window.setTimeout(() => {
        window.removeEventListener('keydown', handleKey, true);
        overlay.close();
        overlay.remove();
        // A clicked opener would now show a keyboard ring it did not have (see blurActiveElement).
        if (!openerHadRing && opener instanceof HTMLElement && document.activeElement === opener) opener.blur();
        resolve(result);
      }, 120);
    };

    // On the window, before every other listener: no key typed here is meant for the page.
    // Enter and Space press the focused button by themselves.
    const handleKey = (e: KeyboardEvent) => {
      e.stopImmediatePropagation();
      if (isImeKey(e)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        answer(false);
      } else if (e.key === 'Enter' && (e.repeat || answered)) {
        e.preventDefault(); // still held from what opened the box
      }
    };
    window.addEventListener('keydown', handleKey, true);
    // The browser's own way out: the Back gesture on Android.
    overlay.addEventListener('cancel', (e) => { e.preventDefault(); answer(false); });
    overlay.addEventListener('close', () => answer(false));
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) answer(false); });
    cancelButton.addEventListener('click', () => answer(false));
    confirmButton.addEventListener('click', () => answer(true));

    document.body.appendChild(overlay);
    overlay.showModal();
    confirmButton.focus();
  });
}

// ============================================
// Simple standalone toast function (no Provider needed)
// ============================================
let toastContainer: HTMLDivElement | null = null;

function getToastContainer() {
  if (!toastContainer) {
    toastContainer = document.createElement('div');
    toastContainer.id = 'toast-container';
    toastContainer.className = 'fixed top-4 left-1/2 -translate-x-1/2 z-[100] flex flex-col items-center gap-2 max-w-[26rem]';
    document.body.appendChild(toastContainer);
  }
  return toastContainer;
}

/** `duration`: longer for a message that takes reading, such as a database error. */
export function toast(message: string, type: Toast['type'] = 'success', { duration = 3000 }: { duration?: number } = {}) {
  const container = getToastContainer();
  const toastEl = document.createElement('div');
  toastEl.className = `${
    type === 'success' ? 'bg-green-9' : type === 'error' ? 'bg-red-9' : 'bg-brand'
  } text-white px-4 py-3 rounded-lg shadow-lv2 flex items-center gap-3 min-w-[200px]`;
  toastEl.style.animation = 'slideIn 0.3s ease-out';

  const iconSvg = type === 'success'
    ? '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7" />'
    : type === 'error'
    ? '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />'
    : '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />';

  toastEl.innerHTML = `
    <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">${iconSvg}</svg>
    <span class="text-sm min-w-0 wrap-anywhere"></span>
  `;
  toastEl.querySelector('span')!.textContent = message;

  container.appendChild(toastEl);

  setTimeout(() => {
    toastEl.style.animation = 'slideOut 0.3s ease-in';
    setTimeout(() => {
      container.removeChild(toastEl);
    }, 300);
  }, duration);
}
