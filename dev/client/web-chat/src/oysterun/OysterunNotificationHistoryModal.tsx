import React, { useEffect, useState } from 'react';
import { OysterunOverlay } from './OysterunOverlay';
import {
  formatNotificationHistoryTime,
  readOysterunNotificationHistory,
  subscribeOysterunNotificationHistory,
  type OysterunNotificationHistoryItem,
} from './OysterunNotificationHistory';

type Props = {
  open: boolean;
  onClose: () => void;
};

export function OysterunNotificationHistoryModal({ open, onClose }: Props) {
  const [items, setItems] = useState<OysterunNotificationHistoryItem[] | null>(null);

  useEffect(() => {
    if (!open) return undefined;
    let active = true;
    const load = () => {
      void readOysterunNotificationHistory().then((next) => {
        if (active) setItems(next);
      });
    };
    load();
    const unsubscribe = subscribeOysterunNotificationHistory(load);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      active = false;
      unsubscribe();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  const now = new Date();

  return (
    <OysterunOverlay
      open={open}
      title="Notifications"
      subtitle="Latest 20"
      labelledBy="oysterun-notification-history-title"
      testId="oysterun-notification-history-modal"
      dialogClassName="oysterun-notification-history-dialog"
      onClose={onClose}
      closeLabel="Close notifications"
    >
      {items === null ? (
        <div className="oysterun-notification-history-empty">Loading notifications...</div>
      ) : items.length === 0 ? (
        <div
          className="oysterun-notification-history-empty"
          data-testid="oysterun-notification-history-empty"
        >
          No recent notifications.
        </div>
      ) : (
        <div
          className="oysterun-notification-history-list"
          data-testid="oysterun-notification-history-list"
        >
          {items.map((item) => {
            const isError = item.tone === 'error';
            return (
              <article
                key={item.id}
                className={`oysterun-notification-history-card${isError ? ' is-error' : ''}`}
                data-notification-tone={item.tone}
                data-notification-id={item.id}
              >
                <div className="oysterun-notification-history-meta">
                  <span>{isError ? 'Error' : 'Notice'}</span>
                  <time dateTime={item.created_at}>
                    {formatNotificationHistoryTime(item.created_at, now)}
                  </time>
                </div>
                {item.title ? (
                  <strong className="oysterun-notification-history-title">{item.title}</strong>
                ) : null}
                <div>{item.message}</div>
                {item.action_label && item.action_href ? (
                  <div className="oysterun-notification-history-action-row">
                    <a
                      className="oysterun-notification-history-action-btn"
                      href={item.action_href}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {item.action_label}
                    </a>
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      )}
    </OysterunOverlay>
  );
}
