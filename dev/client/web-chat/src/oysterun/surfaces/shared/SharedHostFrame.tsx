import { OysterunArrow } from '../../OysterunControls';
import React, { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';

import sessionActionStyles from '../../../../../session-data/session-action-menu-contract.css?raw';
import sessionNoticeStyles from '../../../../../session-data/session-notice.css?raw';
import legacyStyles from '../../../../../web/src/styles.css?raw';
import { isOysterunCapacitorIOSRuntime } from '../../OysterunNotificationRuntime';
import { isOysterunAndroidApp } from '../../device/OysterunDevice';
import { OysterunUpdateReminderBox } from '../../OysterunUpdateReminder';
import { SessionSurfaceStatus } from '../SessionSurfaceStatus';
import { OysterunPageSidebarToggle } from '../../OysterunSessionSwitcher';

import { SHARED_HOST_MENU_ITEMS } from './sharedHostMenu';
import { OYSTERUN_CHAT_TITLE_STYLE } from '../../OysterunPageTitle';

export { SHARED_HOST_MENU_ITEMS };

// The Chat client's global element reset (src/index.css) is not part of the
// Host page design: it left-aligned button labels and drew checkboxes and
// selects without their native look. Host pages restore the browser defaults
// they had before React; the legacy rules below still override them.
const CHAT_RESET_REVERT = `
a { color: revert; text-decoration: revert; }
a:hover { text-decoration: revert; }
b { font-weight: revert; }
label { margin: revert; padding: revert; }
button, textarea {
  margin: revert; padding: revert; background-color: revert; color: revert;
  font-family: revert; font-size: revert; font-weight: revert;
  line-height: revert; letter-spacing: revert; border: revert;
}
button {
  max-width: revert; text-transform: revert; text-align: revert;
  overflow: revert; -webkit-appearance: revert;
}
textarea, input, input[type], input[type='text'], input[type='username'],
input[type='password'], input[type='email'], input[type='checkbox'] {
  -webkit-appearance: revert; -moz-appearance: revert; appearance: revert;
}
textarea { word-spacing: revert; }
& { font-variant-ligatures: normal; }
`;

// R1027-OW8 / P818: All single-value selects across all Host surfaces share
// the unified 16px #7a6651 stroke-1.75 SVG chevron (Type 2b).
const SELECT_ARROW = `
select:not([multiple]):not([size]) {
  -webkit-appearance: none;
  appearance: none;
  padding-right: 36px;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath d='M4 6l4 4 4-4' fill='none' stroke='%237a6651' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 12px center;
  background-size: 16px 16px;
}
`;

// P442 (Owner 2026-10-31): confirmation actions are full-width, with the
// primary action above Cancel. Diagnostic-data actions share one compact grey
// row treatment. Accepted row actions retain the desktop design and become
// 40px high at phone width.
const UPDATE_CONFIRM_ACTIONS = `
.host-update-confirmation-button-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-items: stretch;
  gap: 10px;
}
.host-update-confirmation-button-row > button {
  box-sizing: border-box;
  width: 100%;
  height: 48px;
  min-height: 48px;
  margin: 0;
  padding-block: 0;
  text-align: center;
}

.scheduler-delete-confirm-actions {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-items: stretch;
  gap: 10px;
  width: 100%;
}
.scheduler-delete-confirm-actions > button {
  box-sizing: border-box;
  width: 100%;
  height: 48px;
  min-height: 48px;
  margin: 0;
  padding-block: 0;
  text-align: center;
}

.p442-primary-row-action {
  box-sizing: border-box;
  width: 100%;
  height: 47px;
  min-height: 47px;
  padding-block: 0;
  text-align: center;
}

.p442-diagnostic-row-action {
  box-sizing: border-box;
  width: 100%;
  height: 37px;
  min-height: 37px;
  padding: 0 12px;
  border: 1px solid var(--line);
  border-radius: 14px;
  background: rgba(39, 28, 18, 0.06);
  color: var(--ink);
  font-size: 13px;
  font-weight: 700;
  text-align: center;
}

@media (max-width: 599px), (max-height: 479px) {
  .host-update-confirmation-button-row > button,
  .scheduler-delete-confirm-actions > button,
  .p442-primary-row-action {
    height: 40px;
    min-height: 40px;
  }
}
`;

// Owner walk follow-up (2026-11-01): orange actions in Host Preferences,
// including both actions in confirmation cards, use the same full-row 40px
// treatment on desktop and phone. The grey URL Copy controls retain their
// original inline layout. Other Host pages retain their accepted P442 sizes.
const HOST_PREFERENCES_PRIMARY_ACTIONS = `
#host-preferences-view .btn-primary {
  box-sizing: border-box;
  width: 100%;
  height: 40px;
  min-height: 40px;
  margin-inline: 0;
  padding-block: 0;
  text-align: center;
}
#host-preferences-view .host-update-confirmation-button-row > button {
  height: 40px;
  min-height: 40px;
}
`;

// P800 / P822 (Owner 2026-12-15 / 2026-12-16): Host Preferences uses one unified
// phone-style single-column card UI across all viewports (max-width 640px,
// full-width primary actions). The floating ON THIS PAGE TOC uses stepped
// container-query tiers: sticky top dropdown bar on narrow phones (< 440px) <->
// compact 152px left rail (440px–679px, foldables/split-screen with sidebar) <->
// medium 196px left rail (680px–859px, foldables without sidebar & tablets) <->
// full 236px left rail centered alongside the 640px card column (>= 860px).
export const HOST_PREFERENCES_WIDE_TOC_LAYOUT = `
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] {
  container-name: host-prefs;
  container-type: inline-size;
  scroll-behavior: smooth;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] > .page-screen {
  flex: 0 0 auto;
  height: auto;
  min-height: 100%;
  overflow: visible;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell {
  flex: 0 0 auto;
  height: auto;
  min-height: 100%;
  display: flex;
  flex-direction: column;
  gap: 0;
  width: min(100%, 640px);
  margin: 0 auto;
  padding: 14px 14px 36px;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-main-col {
  flex: 0 0 auto;
  min-width: 0;
  width: 100%;
  max-width: 640px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .table-panel,
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] #host-debug-options {
  scroll-margin-top: 68px;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-toc-panel {
  flex: 0 0 auto;
  position: sticky;
  top: 8px;
  z-index: 40;
  margin-bottom: 16px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: rgba(255, 250, 243, 0.94);
  box-shadow: 0 8px 22px rgba(43, 27, 12, 0.07);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  overflow: visible;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-toc-summary {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 11px 14px;
  border: 0;
  background: transparent;
  cursor: pointer;
  font-family: inherit;
  font-weight: 800;
  font-size: 13px;
  color: var(--ink);
  min-height: 44px;
  text-align: left;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-toc-summary-left {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-toc-summary-label {
  font-size: 12px;
  font-weight: 850;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--ink-soft);
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-toc-current {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--accent-strong, #8e451f);
  font-size: 13px;
  font-weight: 700;
  margin-left: auto;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-toc-chevron {
  flex: 0 0 auto;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-toc-nav {
  display: none;
  padding: 2px 12px 12px;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-toc-panel[data-open="true"] .hp-toc-nav {
  display: block;
  position: absolute;
  top: calc(100% + 6px);
  left: -1px;
  right: -1px;
  z-index: 45;
  max-height: calc(100dvh - 180px);
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  padding: 8px 10px 10px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: rgba(255, 250, 243, 0.98);
  box-shadow: 0 12px 28px rgba(43, 27, 12, 0.14);
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-toc-heading {
  display: none;
  font-size: 10.5px;
  font-weight: 750;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--ink-soft);
  opacity: 0.78;
  padding: 0 2px 9px;
  margin: 0 0 10px;
  border-bottom: 1px solid rgba(62, 47, 31, 0.12);
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-toc-group-heading {
  font-size: 10.5px;
  font-weight: 800;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  color: var(--ink-soft);
  padding: 4px 2px 4px 0;
  margin: 0;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-toc-group-divider {
  margin: 10px 0 8px;
  border: 0;
  border-top: 1px solid rgba(62, 47, 31, 0.12);
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-section-group-heading {
  font-size: 11px;
  font-weight: 850;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--ink-soft);
  padding: 4px 2px 2px;
  margin: 0;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-section-group-divider {
  margin: 10px 0 6px;
  border: 0;
  border-top: 1px solid rgba(62, 47, 31, 0.14);
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-toc-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-toc-item-primary {
  margin-left: 11px;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-toc-link {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
  border-left: 3px solid transparent;
  border-radius: 6px;
  color: var(--ink-soft);
  font-size: 13px;
  font-weight: 600;
  line-height: 1.3;
  text-decoration: none;
  min-height: 34px;
  transition: background 0.14s, color 0.14s, border-color 0.14s;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-toc-link:hover,
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-toc-link:focus-visible {
  background: rgba(185, 99, 53, 0.08);
  color: var(--ink);
  outline: none;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-toc-link[aria-current="location"] {
  border-left-color: var(--accent);
  background: var(--accent-soft, rgba(185, 99, 53, 0.12));
  color: var(--accent-strong, #8e451f);
  font-weight: 800;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-toc-item-sub {
  margin-left: 23px;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-toc-item-sub .hp-toc-link {
  font-size: 12.5px;
  padding: 5px 10px;
  min-height: 30px;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-toc-tag {
  font-size: 10px;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  padding: 2px 6px;
  border-radius: 999px;
  background: rgba(62, 47, 31, 0.07);
  color: var(--ink-soft);
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-toc-update-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent, #a65c37);
  flex-shrink: 0;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .table-panel.hp-section-highlight {
  border-color: var(--accent, #a65c37);
  box-shadow: 0 0 0 3px rgba(166, 92, 55, 0.2);
  transition: box-shadow 0.25s ease, border-color 0.25s ease;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .host-provider-update-row {
  margin-top: 8px;
  padding: 9px 11px;
  border-radius: 10px;
  background: #f6ecde;
  border: 1px solid #d9c5a9;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 13px;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .host-provider-update-row.is-manual {
  background: #faf6ef;
  border-color: #dfd6c7;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .host-provider-manual-copy {
  display: flex;
  flex-direction: column;
  gap: 3px;
  flex: 1 1 0%;
  min-width: 200px;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .host-provider-manual-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 999px;
  background: #ece6dd;
  color: #5a5248;
  font-size: 11px;
  font-weight: 600;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .host-provider-manual-reason {
  margin: 0;
  font-size: 12px;
  color: var(--muted, #655d52);
  line-height: 1.4;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .host-provider-manual-copy-btn {
  flex-shrink: 0;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .host-provider-update-copy {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .host-provider-update-pill {
  background: #f2e2d8;
  color: var(--accent, #a65c37);
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .host-provider-update-pill.is-skipped {
  background: #ece6dd;
  color: #655d52;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .host-provider-update-outcome {
  margin-top: 6px;
  font-weight: 500;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .host-provider-update-outcome.is-success {
  color: #226643;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .host-provider-update-outcome.is-error {
  color: #8f2424;
}
@media (max-width: 640px) {
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .host-provider-update-row.is-manual {
    flex-direction: column;
    flex-wrap: nowrap;
    align-items: stretch;
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .host-provider-manual-copy {
    flex: none;
    min-width: 0;
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .host-provider-manual-copy-btn {
    width: 100%;
    min-height: 44px;
    justify-content: center;
  }
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-restore-collapse {
  border: 0;
  border-radius: 0;
  background: transparent;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-restore-collapse-header {
  width: 100%;
  border: 0;
  background: transparent;
  color: var(--ink, #24211d);
  padding: 8px 0;
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 8px;
  cursor: pointer;
  text-align: left;
  font: inherit;
  font-weight: 600;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-restore-collapse-body {
  border-top: 1px solid var(--line, #e2d8ca);
  padding: 10px 0 0;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-restore-toolbar {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-restore-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-restore-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 11px;
  border: 1px solid #ebe2d5;
  border-radius: 10px;
  background: #fdfbf8;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-restore-row-info {
  flex: 1 1 auto;
  min-width: 0;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-restore-row-btn {
  white-space: nowrap;
  flex-shrink: 0;
  width: auto;
  min-width: max-content;
  padding: 7px 12px;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-restore-row-name {
  font-size: 13.5px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-restore-row-sub {
  font-size: 12px;
  color: var(--ink-soft, #6e665c);
  margin-top: 2px;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-restore-row-sub.is-failed {
  color: #8e2731;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-restore-empty {
  padding: 12px 10px;
  text-align: center;
  color: #226643;
  background: #e7f3ec;
  border-radius: 10px;
  font-size: 13px;
  font-weight: 500;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-title-with-info {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  max-width: 100%;
  min-width: 0;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-info-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex: 0 0 auto;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-info-btn {
  position: relative;
  appearance: none;
  border: 0;
  background: transparent;
  color: #82705d;
  inline-size: 44px;
  block-size: 44px;
  min-inline-size: 44px;
  min-block-size: 44px;
  flex: 0 0 44px;
  border-radius: 999px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: color 0.15s ease;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-info-btn::before {
  content: "";
  position: absolute;
  inline-size: 20px;
  block-size: 20px;
  border-radius: 999px;
  pointer-events: none;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-info-btn svg {
  display: block;
  width: 15px;
  height: 15px;
  flex-shrink: 0;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-info-btn:hover,
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-info-btn:focus-visible,
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-info-btn[aria-expanded="true"] {
  background: transparent;
  border: 0;
  color: #95532c;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-info-btn:focus-visible {
  outline: 2px solid #95532c;
  outline-offset: 2px;
}
.hp-info-popover {
  position: fixed;
  z-index: 10050;
  box-sizing: border-box;
  width: min(360px, calc(100vw - 24px));
  max-width: calc(100vw - 24px);
  background: #fffdfa;
  color: var(--ink, #271c12);
  border: 1px solid var(--line-strong, rgba(62, 47, 31, 0.22));
  border-radius: 12px;
  padding: 12px 14px;
  box-shadow: 0 12px 32px rgba(39, 28, 18, 0.18), 0 2px 6px rgba(39, 28, 18, 0.08);
  font-family: inherit;
  font-size: 13px;
  font-weight: 400;
  line-height: 1.5;
  text-transform: none;
  letter-spacing: normal;
  text-align: left;
}
.hp-info-popover p {
  margin: 0 0 8px;
}
.hp-info-popover p:last-child {
  margin-bottom: 0;
}
.hp-info-popover a {
  color: var(--accent-strong, #8e451f);
  font-weight: 600;
  text-decoration: underline;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-pill-amber {
  background: rgba(156, 98, 22, 0.14);
  color: #9c6216;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] #host-preferences-account-section .toolbar {
  width: 100%;
}
#host-preferences-view[data-oysterun-p800-layout="toc-wide"] #host-account-unbind-btn {
  width: 100%;
  flex: 1 1 100%;
}

@container host-prefs (min-width: 440px) {
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc {
    width: 100%;
    max-width: none;
    padding: 16px 10px 40px;
    display: grid;
    grid-template-columns: 152px minmax(0, 640px);
    justify-content: center;
    gap: 12px;
    align-items: start;
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc .hp-toc-panel {
    grid-column: 1;
    grid-row: 1;
    position: sticky;
    top: 12px;
    margin-bottom: 0;
    max-height: calc(100dvh - 100px);
    overflow: auto;
    background: rgba(255, 250, 243, 0.86);
    box-shadow: 0 10px 28px rgba(43, 27, 12, 0.06);
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc .hp-main-col {
    grid-column: 2;
    grid-row: 1;
    max-width: 640px;
    min-width: 0;
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc .hp-toc-summary {
    display: none;
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc .hp-toc-nav,
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc .hp-toc-panel[data-open="true"] .hp-toc-nav {
    display: block;
    position: static;
    top: auto;
    left: auto;
    right: auto;
    z-index: auto;
    max-height: none;
    overflow: visible;
    padding: 10px 7px;
    border: 0;
    border-radius: 0;
    background: transparent;
    box-shadow: none;
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc .hp-toc-heading {
    display: block;
    padding: 0 6px 6px;
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc .hp-toc-link {
    font-size: 12px;
    padding: 5px 7px;
    min-height: 30px;
    gap: 5px;
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc .hp-toc-item-sub {
    margin-left: 23px;
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc .hp-toc-item-sub .hp-toc-link {
    font-size: 11.5px;
    padding: 4px 7px;
    min-height: 28px;
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .table-panel,
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] #host-debug-options {
    scroll-margin-top: 20px;
  }
}

#host-preferences-view[data-oysterun-p800-layout="toc-wide"] #host-pairing-qr-value {
  min-width: 0;
}

@container host-prefs (max-width: 599.98px) {
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc.has-pairing-qr {
    display: flex;
    flex-direction: column;
    gap: 0;
    width: min(100%, 640px);
    max-width: 640px;
    margin: 0 auto;
    padding: 14px 14px 36px;
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc.has-pairing-qr .hp-toc-panel {
    grid-column: auto;
    grid-row: auto;
    position: sticky;
    top: 8px;
    margin-bottom: 16px;
    max-height: none;
    overflow: visible;
    background: rgba(255, 250, 243, 0.94);
    box-shadow: 0 8px 22px rgba(43, 27, 12, 0.07);
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc.has-pairing-qr .hp-main-col {
    grid-column: auto;
    grid-row: auto;
    width: 100%;
    max-width: 640px;
    min-width: 0;
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc.has-pairing-qr .hp-toc-summary {
    display: flex;
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc.has-pairing-qr .hp-toc-nav {
    display: none;
    position: static;
    padding: 2px 12px 12px;
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc.has-pairing-qr .hp-toc-panel[data-open="true"] .hp-toc-nav {
    display: block;
    position: absolute;
    top: calc(100% + 6px);
    left: -1px;
    right: -1px;
    z-index: 45;
    max-height: calc(100dvh - 180px);
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
    padding: 8px 10px 10px;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: rgba(255, 250, 243, 0.98);
    box-shadow: 0 12px 28px rgba(43, 27, 12, 0.14);
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc.has-pairing-qr .hp-toc-heading {
    display: none;
    padding: 0 2px 9px;
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc.has-pairing-qr .hp-toc-link {
    font-size: 13px;
    padding: 7px 10px;
    min-height: 34px;
    gap: 8px;
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc.has-pairing-qr .hp-toc-item-sub .hp-toc-link {
    font-size: 12.5px;
    padding: 5px 10px;
    min-height: 30px;
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc.has-pairing-qr .table-panel,
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc.has-pairing-qr #host-debug-options {
    scroll-margin-top: 68px;
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] #host-pairing-qr-value {
    padding-inline: 6px;
  }
}

@container host-prefs (min-width: 440px) and (max-width: 679.98px) {
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .p584-custom-address {
    grid-template-areas: "field field" "full copy";
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .p584-custom-address-suffix {
    display: none;
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .p584-custom-address-full {
    display: block;
  }
}

@container host-prefs (min-width: 680px) {
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc {
    padding: 18px 18px 44px;
    grid-template-columns: 196px minmax(0, 640px);
    gap: 18px;
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc .hp-toc-panel {
    top: 14px;
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc .hp-toc-nav,
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc .hp-toc-panel[data-open="true"] .hp-toc-nav {
    padding: 12px 9px;
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc .hp-toc-heading {
    padding: 0 8px 7px;
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc .hp-toc-link {
    font-size: 12.5px;
    padding: 6px 9px;
    min-height: 32px;
    gap: 7px;
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc .hp-toc-item-sub {
    margin-left: 23px;
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc .hp-toc-item-sub .hp-toc-link {
    font-size: 12px;
    padding: 5px 9px;
    min-height: 29px;
  }
}

@container host-prefs (min-width: 860px) {
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc {
    padding: 20px clamp(18px, 2.5vw, 36px) 48px;
    grid-template-columns: 236px minmax(0, 640px);
    gap: clamp(18px, 2.5vw, 32px);
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc .hp-toc-panel {
    top: 16px;
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc .hp-toc-nav,
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc .hp-toc-panel[data-open="true"] .hp-toc-nav {
    padding: 14px 10px;
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc .hp-toc-heading {
    padding: 0 8px 8px;
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc .hp-toc-link {
    font-size: 13px;
    padding: 7px 10px;
    min-height: 34px;
    gap: 8px;
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc .hp-toc-item-sub {
    margin-left: 23px;
  }
  #host-preferences-view[data-oysterun-p800-layout="toc-wide"] .hp-shell.has-toc .hp-toc-item-sub .hp-toc-link {
    font-size: 12.5px;
    padding: 5px 10px;
    min-height: 30px;
  }
}
`;

// P449 follow-up: page-top notices stay above shared workflow overlays (300),
// while an open Host drawer must stay above those notices (330) so its first
// item remains visible and clickable. Portal-backed row/title menus already
// use 10000 in their owning styles.
const INTERACTIVE_MENU_STACKING = `
.menu-drawer {
  z-index: 340;
}
`;

// @keyframes cannot be nested in a style rule; they stay top-level.
function hoistKeyframes(css: string): { keyframes: string; rules: string } {
  const keyframes: string[] = [];
  let rules = '';
  let index = 0;
  const pattern = /@keyframes\s+[\w-]+\s*\{/g;
  for (let match = pattern.exec(css); match; match = pattern.exec(css)) {
    let depth = 1;
    let end = match.index + match[0].length;
    while (depth > 0 && end < css.length) {
      if (css[end] === '{') depth += 1;
      else if (css[end] === '}') depth -= 1;
      end += 1;
    }
    rules += css.slice(index, match.index);
    keyframes.push(css.slice(match.index, end));
    index = end;
    pattern.lastIndex = end;
  }
  return { keyframes: keyframes.join('\n'), rules: rules + css.slice(index) };
}

// The legacy Host-page styles apply only inside the shell. They are nested
// under the shell class rather than wrapped in @scope: WebKit (Safari and the
// iOS App) ignores @scope rules for form controls, which left every text
// input unstyled there (R1027-OW6).
const sharedHostStyles = hoistKeyframes(
  [
    CHAT_RESET_REVERT,
    legacyStyles,
    sessionActionStyles,
    sessionNoticeStyles,
    SELECT_ARROW,
    UPDATE_CONFIRM_ACTIONS,
    HOST_PREFERENCES_PRIMARY_ACTIONS,
    INTERACTIVE_MENU_STACKING,
  ]
    .join('\n')
    .replace(/:root\s*\{/g, '& {')
    .replace(/html\s*,\s*body\s*\{/g, '& {')
    // beta.32 keyed some page rules on <body> attributes; the shell carries them.
    .replace(/body\[(data-current-screen|data-oysterun-capacitor-ios)=/g, '&[$1=')
);

// P598: Android draws the App edge to edge; the gesture bar (env(safe-area-inset-bottom)) covered the last control of
// a scrolled page, such as Session Setup's Start Session, and swallowed taps on it. The page scroller now ends above
// the gesture bar (its content overflows from nested blocks, so padding or a trailing spacer would not move it).
const ANDROID_APP_PAGE_BOTTOM_INSET = `.oysterun-shared-host-shell[data-oysterun-capacitor-android="true"] .view-page-scroll.view {
  margin-bottom: env(safe-area-inset-bottom, 0px);
}`;

const SELF_HOSTED_PREFERENCES_STYLES = `.oysterun-shared-host-shell .hp-self-hosted-disclosure {
  border: 1px solid rgba(62, 47, 31, 0.14);
  border-radius: 10px;
  background: rgba(255, 252, 247, 0.72);
  padding: 10px 12px;
}
.oysterun-shared-host-shell .hp-self-hosted-header {
  display: flex;
  align-items: center;
  gap: 6px;
}
.oysterun-shared-host-shell .hp-self-hosted-toggle-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: transparent;
  border: 0;
  padding: 2px 0;
  margin: 0;
  color: var(--ink);
  font-size: 13.5px;
  font-weight: 700;
  cursor: pointer;
  text-align: left;
}
.oysterun-shared-host-shell .hp-self-hosted-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid rgba(62, 47, 31, 0.1);
}
.oysterun-shared-host-shell .hp-self-hosted-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.oysterun-shared-host-shell .hp-self-hosted-field-label {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--ink);
}
.oysterun-shared-host-shell .hp-self-hosted-dual-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
@media (max-width: 640px) {
  .oysterun-shared-host-shell .hp-self-hosted-dual-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
.oysterun-shared-host-shell .hp-self-hosted-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.oysterun-shared-host-shell .hp-self-hosted-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  border: 1px solid rgba(62, 47, 31, 0.16);
  background: rgba(244, 236, 221, 0.65);
  color: var(--ink-soft);
}
.oysterun-shared-host-shell .hp-self-hosted-pill[data-registered="true"] {
  border-color: rgba(42, 139, 78, 0.35);
  background: rgba(42, 139, 78, 0.12);
  color: #1f6b3b;
}
.oysterun-shared-host-shell .hp-self-hosted-verified {
  font-size: 12.5px;
  font-weight: 600;
  color: #1f6b3b;
}`;

export const SHARED_HOST_SCOPED_STYLES = `${sharedHostStyles.keyframes}
.oysterun-shared-host-shell {
${sharedHostStyles.rules}
}
${HOST_PREFERENCES_WIDE_TOC_LAYOUT}
${ANDROID_APP_PAGE_BOTTOM_INSET}
${SELF_HOSTED_PREFERENCES_STYLES}`;

export function SharedHostFrame({
  title,
  backPath,
  children,
  topbarActions,
  onBack,
  root = false,
  subtitle,
  rootTopbarMode,
  collectionWorkspace = false,
  screen,
  chatTitle = rootTopbarMode?.startsWith('scheduler') ?? false,
}: {
  title: string;
  backPath: string;
  children: ReactNode;
  topbarActions?: ReactNode;
  onBack?: () => void;
  root?: boolean;
  subtitle?: string;
  rootTopbarMode?: 'sessions' | 'scheduler' | 'scheduler-setup';
  // beta.32 body[data-current-screen] value for page-specific rules.
  screen?: string;
  // beta.32 used the collection workspace for Sessions and Folder Sessions.
  collectionWorkspace?: boolean;
  // P526 (Owner): the title uses the Chat title style (Host Preferences, Token Usage).
  chatTitle?: boolean;
}) {
  const navigate = useNavigate();
  // P421: a first-level page (a root page, or one whose ← went to the former
  // Sessions page) starts with the sidebar toggle; second-level pages keep ←.
  const firstLevel = root || (backPath === '/app/sessions' && !onBack);
  return (
    <div
      className="oysterun-shared-host-shell"
      data-current-screen={screen}
      data-oysterun-capacitor-ios={String(isOysterunCapacitorIOSRuntime())}
      data-oysterun-capacitor-android={String(isOysterunAndroidApp())}
      data-oysterun-shared-frame="true"
      data-oysterun-frontend="web-chat"
    >
      <style>{SHARED_HOST_SCOPED_STYLES}</style>
      <div id="app" style={{ display: 'block' }}>
        <div className="app-shell">
          <header
            className={`topbar${rootTopbarMode ? ` ${rootTopbarMode}-mode` : ''}`}
            data-oysterun-browser-real-topbar-owner="true"
          >
            <div className="topbar-left">
              {firstLevel ? (
                <OysterunPageSidebarToggle />
              ) : (
                <OysterunArrow
                  className="icon-btn"
                  id="topbar-back-btn"
                  type="button"
                  aria-label="Go back"
                  onClick={() => (onBack ? onBack() : navigate(backPath))} />
              )}
              <div className="topbar-title" style={rootTopbarMode?.startsWith('scheduler') ? { justifySelf: 'start', textAlign: 'left' } : undefined}>
                {root ? (
                  <button
                    className="brand-link"
                    type="button"
                    onClick={() => navigate('/app/sessions')}
                  >
                    <strong
                      data-oysterun-page-title={chatTitle ? 'chat' : undefined}
                      style={chatTitle ? OYSTERUN_CHAT_TITLE_STYLE : undefined}
                    >
                      {title}
                    </strong>
                    <span>{subtitle}</span>
                  </button>
                ) : (
                  <div className="page-title">
                    <strong
                      data-oysterun-page-title={chatTitle ? 'chat' : undefined}
                      style={chatTitle ? OYSTERUN_CHAT_TITLE_STYLE : undefined}
                    >
                      {title}
                    </strong>
                    {subtitle ? <span>{subtitle}</span> : null}
                  </div>
                )}
              </div>
            </div>
            <div className="topbar-right">{topbarActions}</div>
          </header>
          <SessionSurfaceStatus appearance="original" leadingNotification={<OysterunUpdateReminderBox />} />
          <main
            className={`workspace${
              rootTopbarMode === 'sessions' || collectionWorkspace ? ' collection-workspace' : ''
            }`}
            data-oysterun-shared-frame-workspace="true"
          >
            {children}
          </main>
        </div>
      </div>
    </div>
  );
}
