import React, { useEffect } from 'react';
import { t } from '../i18n';

// Sends the signed-in user to the hub home (used when this module has no profile for them).
export default function RedirectToHub({ hubHome }) {
  useEffect(() => { window.location.replace(hubHome); }, [hubHome]);
  return (
    <div className="dashboard-shell">
      <div className="empty-state" style={{ marginTop: 80 }}>
        <div className="loading-spinner" />
        <a className="logout-button" href={hubHome}>{t('Go to Operations Hub')}</a>
      </div>
    </div>
  );
}
