import React, { useEffect, useCallback } from 'react';
import { t } from '../i18n';
import { alertText } from '../lib/labels';

// Toast notification component
// onClose must be stable (useCallback): an inline arrow changes on every parent render, which restarted the
// 6 s timer on every 15 s poll so toasts never went away by themselves.
export default function Toast({ id, message, type, onClose }) {
  const close = useCallback(() => onClose(id), [onClose, id]);
  useEffect(() => {
    const timer = setTimeout(close, 6000);
    return () => clearTimeout(timer);
  }, [close]);

  const tone = {
    critical: 'toast-critical',
    high: 'toast-warning',
    resolved: 'toast-success',
    info: 'toast-info',
  }[type] || 'toast-info';

  return (
    <div
      className={`toast ${tone} animate-slide-in`}
      onClick={close}
      role="alert"
      title={t('Click to dismiss')}
    >
      <span className="toast-dot" aria-hidden="true" />
      <span className="toast-text">{alertText(message)}</span>
      <button
        type="button"
        className="toast-close"
        onClick={(e) => {
          e.stopPropagation();
          close();
        }}
        aria-label={t('Close notification')}
      >
        ×
      </button>
    </div>
  );
}
