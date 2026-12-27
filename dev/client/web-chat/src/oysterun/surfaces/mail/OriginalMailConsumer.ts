// @ts-nocheck
// Original Mail renderer/actions extracted from d991edc00322e49184ad6b31c688a1d7f3e66ab5.
// Only framework/transport/navigation bindings below replace legacy dashboard globals.
import { OYSTERUN_MORE_GLYPH } from '../../OysterunControls';
import { hostMailAuthor } from './mailAvatar';
import MarkdownIt from 'markdown-it';
import { loadOysterunKnownHostOrigins } from '../../OysterunHostOrigins';
import { MAIL_APP_PAGE_PATH, MAIL_SAME_PAGE_KINDS, normalizeTrustedMailHref as normalizeMailHref } from './mailLinkTarget.js';
import { withUrlCjkBoundaryMarkdownIt } from '../../urlCjkBoundary.mjs';
import {
  beginMailUnreadMutation,
  beginMailUnreadRead,
  commitMailUnreadMutation,
  commitMailUnreadRead,
  invalidateMailUnreadReads,
  subscribeMailUnreadConflictReconcile,
  subscribeMailUnreadCount,
} from './useMailUnreadCount';
import { hasOysterunNewTabIntent } from '../../useOysterunInlineLinkHandlers';
import { oysterunTranslateUserError } from '../../oysterunUserError';
import { OYSTERUN_TRAFFIC_LIMIT_MESSAGE } from '../../oysterunTrafficLimit';
export const ORIGINAL_MAIL_MARKUP = `
            <section
              id="mail-view"
              class="view view-page-scroll"
              data-oysterun-mail-ui="p34_4_dashboard_mail_routes"
              data-oysterun-mail-route-list="/app/mail"
              data-oysterun-mail-route-detail="/app/mail/:mail_id"
              data-oysterun-mail-source="/mail/items"
              data-oysterun-mail-auth-shell="dashboard_authenticated"
            >
              <div class="collection-layout mail-collection-layout">
                <div class="collection-shell mail-collection-shell">
                  <section
                    class="panel collection-panel mail-collection-panel"
                    data-oysterun-mail-list-layout="phone_first_row_list"
                    data-oysterun-mail-detail-renderers="markdown_trusted_html"
                    data-oysterun-mail-internal-link-routing="file_preview_explorer"
                  >
                    <div id="mail-error" class="error-box hidden"></div>
                    <div id="mail-status" class="banner hidden"></div>
                    <div
                      class="mail-filter-tabs"
                      id="mail-filter-bar"
                      role="tablist"
                      aria-label="Mail filters"
                    >
                      <button
                        class="mail-filter-tab"
                        type="button"
                        data-mail-filter="inbox"
                        role="tab"
                      >
                        Inbox
                      </button>
                      <button
                        class="mail-filter-tab"
                        type="button"
                        data-mail-filter="unread"
                        role="tab"
                      >
                        Unread
                      </button>
                      <button
                        class="mail-filter-tab"
                        type="button"
                        data-mail-filter="archived"
                        role="tab"
                      >
                        Archived
                      </button>
                      <button
                        class="mail-filter-tab"
                        type="button"
                        data-mail-filter="all"
                        role="tab"
                      >
                        All
                      </button>
                    </div>
                    <div
                      class="collection-list mail-collection-list"
                      id="mail-list-root"
                      data-oysterun-mail-list="host_owned_mail_items"
                    >
                      <div class="empty-state sessions-empty-state">
                        <div>
                          <strong>No mail yet.</strong>
                          <div class="empty-copy">
                            Scheduler and agent updates appear here.
                          </div>
                        </div>
                      </div>
                    </div>
                    <div
                      id="mail-detail-root"
                      class="hidden"
                      data-oysterun-mail-detail="host_owned_mail_item"
                    ></div>
                    <div
                      class="mail-row-menu-layer hidden"
                      id="mail-row-menu-layer"
                      data-oysterun-mail-row-menu-layer="true"
                    ></div>
                  </section>
                </div>
              </div>
            </section>
          `;
export function createOriginalMailConsumer(root, runtime) {
  const BASE = window.location.origin;
  // P605: the one app page a Mail may link to (a failed schedule run's Mail opens its runs).
  const MAIL_FILTERS = ['inbox','unread','archived','all'];
  const MAIL_LIST_LIMIT = 50;
  const sanitizeRouteText = value => typeof value === 'string' ? value.trim() : '';
  const normalizeMailFilter = value => MAIL_FILTERS.includes(sanitizeRouteText(value).toLowerCase()) ? sanitizeRouteText(value).toLowerCase() : 'inbox';
  const $ = id => root.querySelector('#'+id);
  let route = { screen:'mail', mailId:'', filter:'inbox' };
  let mailState = createMailState();
  let mailRowActionMenuState = null;
  // P587: Select mode (all widths): a checkbox column, Select all = the shown mails, bulk read/unread/archive/delete.
  let selection = { active: false, ids: new Set(), busy: false };
  let longPress = null;
  let live = true;
  let generation = 0;
  const normalizeClientRoute = value => value;
  const getCurrentRoute = () => route;
  const buildMailRoute = (opts = {}) => ({screen:'mail',mailId:'',filter:normalizeMailFilter(opts.filter)});
  const buildMailDetailRoute = id => ({screen:'mail',mailId:id,filter:mailState.filter});
  const serializeClientRoute = value => value.mailId ? '/app/mail/'+encodeURIComponent(value.mailId) : '/app/mail'+(value.filter !== 'inbox' ? '?filter='+value.filter : '');
  const navigateToRoute = (value,opts = {}) => runtime.navigate(serializeClientRoute(value),opts.replaceHistory === true);
  const apiWithAuthRetry = async (method,path,body = undefined) => {
    const ticket = generation;
    let result;
    try { result = await runtime.request(path,body === undefined ? {method} : {method,body:JSON.stringify(body)}); }
    catch (error) {
      if (!live || ticket !== generation) throw new Error('Superseded Mail route');
      throw error;
    }
    if (!live || ticket !== generation) throw new Error('Superseded Mail route');
    return result;
  };
  const showToast = (message,error=false,durationMs=undefined) => runtime.notice(message,error,durationMs);
  const showBanner = message => { if (message) showToast(message,true); };
  let lastPresentedError = '';
  let lastPresentedStatus = '';
  const writeTextToClipboard = text => runtime.copy(text);
  const isOysterunCapacitorIOSRuntime = () => runtime.internalBrowser();
  const handleInteractiveRichLinkClick = (anchor, event) => runtime.openRichLink(anchor.getAttribute('href') || anchor.href, route.mailId, !!event && hasOysterunNewTabIntent(event));
  const hydrateRichContent = node => node.querySelectorAll('.rich-text a[href]').forEach(anchor => {
    if(anchor.dataset.boundInteractiveLink) return;
    anchor.dataset.boundInteractiveLink='true';
    anchor.addEventListener('click',event => {
      if(!parseInteractiveRichHref(anchor.getAttribute('href'))) return;
      event.preventDefault();event.stopPropagation();
      const ticket = generation;
      void handleInteractiveRichLinkClick(anchor, event).catch(error=>{
        if (!live || ticket !== generation || error?.message === 'Superseded Mail route') return;
        showBanner(oysterunTranslateUserError(error, { fallback: 'Could not open link.' }));
      });
    });
  });
  // P640: autolinked URLs end before CJK text and fullwidth punctuation.
  const renderer = withUrlCjkBoundaryMarkdownIt(new MarkdownIt({html:false,linkify:true,breaks:true,typographer:false}));
  renderer.disable(['image']); configureMarkdownLinkRule(renderer);
  const renderMarkdownDocument = value => '<div class="markdown-doc rich-text">'+renderer.render(String(value || ''))+'</div>';
      function createMailState() {
        return {
          filter: "inbox",
          items: [],
          itemById: new Map(),
          selectedId: "",
          selectedItem: null,
          listLoaded: false,
          listLoading: false,
          detailLoading: false,
          actionBusyId: "",
          unreadCount: 0,
          status: "",
          error: "",
        };
      }


      function normalizeMailItem(entry) {
        if (!entry || typeof entry !== "object") return null;
        return {
          ...entry,
          id: sanitizeRouteText(entry.id),
          title: sanitizeRouteText(entry.title) || "Untitled mail",
          summary: sanitizeRouteText(entry.summary),
          body_format:
            entry.body_format === "html" || entry.body_format === "markdown"
              ? entry.body_format
              : "markdown",
          body_markdown:
            typeof entry.body_markdown === "string" ? entry.body_markdown : "",
          body_html: typeof entry.body_html === "string" ? entry.body_html : "",
          source_name: sanitizeRouteText(entry.source_name),
          source_type: sanitizeRouteText(entry.source_type),
          source_ref: sanitizeRouteText(entry.source_ref),
          agent_id: sanitizeRouteText(entry.agent_id),
          schedule_id: sanitizeRouteText(entry.schedule_id),
          schedule_run_id: sanitizeRouteText(entry.schedule_run_id),
          severity: sanitizeRouteText(entry.severity) || "info",
          created_at: sanitizeRouteText(entry.created_at),
          updated_at: sanitizeRouteText(entry.updated_at),
          read_at: sanitizeRouteText(entry.read_at),
          archived_at: sanitizeRouteText(entry.archived_at),
          links: Array.isArray(entry.links) ? entry.links : [],
          tags: Array.isArray(entry.tags) ? entry.tags : [],
          metadata:
            entry.metadata && typeof entry.metadata === "object"
              ? entry.metadata
              : {},
        };
      }

      function rememberMailItem(item) {
        const normalized = normalizeMailItem(item);
        if (!normalized?.id) return null;
        mailState.itemById.set(normalized.id, normalized);
        if (mailState.selectedId === normalized.id) {
          mailState.selectedItem = normalized;
        }
        return normalized;
      }

      function rememberMailItems(items) {
        const normalizedItems = Array.isArray(items)
          ? items.map(normalizeMailItem).filter((entry) => entry?.id)
          : [];
        for (const item of normalizedItems) {
          mailState.itemById.set(item.id, item);
        }
        return normalizedItems;
      }

      function shouldShowMailItemForFilter(item, filter = mailState.filter) {
        const normalizedFilter = normalizeMailFilter(filter);
        if (!item?.id) return false;
        if (normalizedFilter === "all") return true;
        if (normalizedFilter === "archived") return Boolean(item.archived_at);
        if (normalizedFilter === "unread") {
          return !item.read_at && !item.archived_at;
        }
        return !item.archived_at;
      }

      // P421 / P870: keep mailState.unreadCount synced from the shared monotonic
      // unread coordinator without ever republishing cached counts on render.
      const stopUnreadSync = subscribeMailUnreadCount((nextCount) => {
        if (!live) return;
        mailState = {
          ...mailState,
          unreadCount: Math.max(0, Number(nextCount) || 0),
        };
      });
      const stopUnreadConflictReconcile =
        typeof subscribeMailUnreadConflictReconcile === "function"
          ? subscribeMailUnreadConflictReconcile(() => {
              if (!live) return;
              void refreshMailUnreadCount({ quiet: true, broadcast: false });
            })
          : () => {};

      function renderMailFilterBar() {
        const currentFilter = normalizeMailFilter(mailState.filter);
        root.querySelectorAll("[data-mail-filter]").forEach((button) => {
          const active =
            button.getAttribute("data-mail-filter") === currentFilter;
          button.classList.toggle("active", active);
          button.setAttribute("aria-selected", active ? "true" : "false");
          button.setAttribute(
            "data-oysterun-mail-filter-active",
            active ? "true" : "false"
          );
        });
      }

      function formatMailTimestamp(value) {
        const timestamp = Date.parse(value || "");
        if (!Number.isFinite(timestamp)) return "";
        return new Intl.DateTimeFormat([], {
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        }).format(new Date(timestamp));
      }

      function getMailItemPreview(item) {
        const summary = sanitizeRouteText(item?.summary);
        if (summary) return summary;
        const body =
          item?.body_format === "html"
            ? sanitizeRouteText(item.body_html).replace(/<[^>]+>/g, " ")
            : sanitizeRouteText(item?.body_markdown);
        return body.replace(/\s+/g, " ").slice(0, 160);
      }

      function getMailSourceLabel(item) {
        return (
          sanitizeRouteText(item?.source_name) ||
          sanitizeRouteText(item?.agent_id) ||
          sanitizeRouteText(item?.source_type) ||
          "Host Mail"
        );
      }

      function getMailActionBusyAttr(mailId) {
        return mailState.actionBusyId === mailId ? "disabled" : "";
      }

      // P587 (Owner): the sending Session's or Scheduler's provider logo, as in the Chat sidebar; the Oysterun icon
      // when the mail has no known Session or Scheduler.
      function renderMailAvatar(item) {
        const avatar = runtime.avatarFor(item);
        const fill = avatar.background ? ` style="background:${esc(avatar.background)}"` : "";
        return `
          <span
            class="collection-row-avatar mail-row-avatar"
            data-oysterun-mail-avatar="${esc(avatar.kind)}"
            title="${esc(avatar.label)}"${fill}
          >
            <img class="mail-row-avatar-image${
              avatar.fit ? ` mail-row-avatar-${esc(avatar.fit)}` : ""
            }" src="${esc(avatar.src)}" alt="${esc(avatar.label)}"${fill} />
          </span>
        `;
      }

      function renderMailActionIcon(name) {
        if (name === "read") {
          return `
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d="M4.5 7h15v10h-15z" />
              <path d="m5 8 7 5 7-5" />
              <path d="m8 12 2.4 2.4L16 9" />
            </svg>
          `;
        }
        if (name === "unread") {
          return `
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d="M4.5 7h15v10h-15z" />
              <path d="m5 8 7 5 7-5" />
              <circle cx="18" cy="6" r="2.2" />
            </svg>
          `;
        }
        if (name === "archive") {
          return `
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d="M4.5 6.5h15v3h-15z" />
              <path d="M6 9.5v8h12v-8" />
              <path d="M9.5 13h5" />
            </svg>
          `;
        }
        if (name === "unarchive") {
          return `
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d="M4.5 6.5h15v3h-15z" />
              <path d="M6 9.5v8h12v-8" />
              <path d="M12 16v-4" />
              <path d="m9.5 14.5 2.5-2.5 2.5 2.5" />
            </svg>
          `;
        }
        if (name === "copy") {
          return `
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d="M8 7.5V5.8c0-1 .8-1.8 1.8-1.8h6.4c1 0 1.8.8 1.8 1.8v8.4c0 1-.8 1.8-1.8 1.8h-1.7" />
              <path d="M5.8 8h6.4c1 0 1.8.8 1.8 1.8v8.4c0 1-.8 1.8-1.8 1.8H5.8c-1 0-1.8-.8-1.8-1.8V9.8C4 8.8 4.8 8 5.8 8Z" />
            </svg>
          `;
        }
        if (name === "trash") {
          return `
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d="M5 7h14" />
              <path d="M9 7V5.8c0-1 .8-1.8 1.8-1.8h2.4c1 0 1.8.8 1.8 1.8V7" />
              <path d="m7 7 1 12c.1 1 1 1.8 2 1.8h4c1 0 1.9-.8 2-1.8l1-12" />
              <path d="M10.5 11v6M13.5 11v6" />
            </svg>
          `;
        }
        return "";
      }

      function getMailRowActionMenuItems(item) {
        if (!item?.id) return [];
        const unread = !item.read_at;
        const archived = Boolean(item.archived_at);
        const busy = mailState.actionBusyId === item.id;
        return [
          {
            action: unread ? "read" : "unread",
            label: unread ? "Mark read" : "Mark unread",
            icon: unread ? "read" : "unread",
            disabled: busy,
          },
          {
            action: archived ? "unarchive" : "archive",
            label: archived ? "Unarchive" : "Archive",
            icon: archived ? "unarchive" : "archive",
            disabled: busy,
          },
          {
            action: "copy",
            label: "Copy mail link",
            icon: "copy",
          },
          {
            action: "delete",
            label: "Delete",
            icon: "trash",
            danger: true,
            disabled: busy,
          },
        ];
      }

      function renderMailRowMenuActionButton({
        action,
        label,
        icon,
        danger = false,
        disabled = false,
      }) {
        return `
          <button
            class="mail-row-menu-action${danger ? " danger" : ""}"
            type="button"
            data-mail-menu-item-action="${esc(action)}"
            role="menuitem"
            aria-disabled="${String(disabled)}"
            ${disabled ? "disabled" : ""}
          >
            <span class="mail-row-menu-action-icon">
              ${renderMailActionIcon(icon)}
            </span>
            <span>${esc(label)}</span>
          </button>
        `;
      }

      function renderMailRow(item) {
        const mailId = item.id;
        const unread = !item.read_at;
        const archived = Boolean(item.archived_at);
        const createdLabel = formatMailTimestamp(item.created_at);
        const preview = getMailItemPreview(item) || "No body preview.";
        const sourceLabel = getMailSourceLabel(item);
        const selecting = selection.active;
        const selected = selecting && selection.ids.has(mailId);
        return `
          <article
            class="collection-row mail-row${
              unread ? " mail-row-unread" : ""
            }${selecting ? " mail-row-selecting" : ""}${selected ? " mail-row-selected" : ""}"
            data-mail-id="${esc(mailId)}"
            data-oysterun-mail-row="true"
            data-scheduler-notice="${hostMailAuthor(item) === 'scheduler'}"
            data-oysterun-mail-row-read="${unread ? "false" : "true"}"
            data-oysterun-mail-row-archived="${archived ? "true" : "false"}"
            data-oysterun-mail-detail-route="${esc(
              serializeClientRoute(buildMailDetailRoute(mailId))
            )}"
          >
            ${
              selecting
                ? `<button
              class="mail-row-check"
              type="button"
              role="checkbox"
              aria-checked="${selected ? "true" : "false"}"
              aria-label="Select mail ${esc(item.title)}"
              data-mail-select-id="${esc(mailId)}"
              ${selection.busy ? "disabled" : ""}
            ><span aria-hidden="true"></span></button>`
                : ""
            }
            <button
              class="collection-row-main mail-row-main"
              type="button"
              data-mail-action="${selecting ? "toggle-select" : "open"}"
              data-mail-id="${esc(mailId)}"
              aria-label="${selecting ? "Select" : "Open"} mail ${esc(item.title)}"
            >
              ${renderMailAvatar(item)}
              <span class="collection-row-copy mail-row-copy">
                <span class="collection-row-title-line mail-row-title-line">
                  <strong title="${esc(item.title)}">${
                    unread
                      ? '<span class="mail-row-unread-dot" aria-hidden="true"></span>'
                      : ""
                  }${esc(item.title)}</strong>
                  <span>${esc(createdLabel || sourceLabel)}</span>
                </span>
                <span class="collection-row-preview mail-row-preview">${esc(preview)}</span>
                <span class="collection-row-details mail-row-details">
                  <span>${esc(sourceLabel)}</span>
                  <span>${esc(item.severity)}</span>
                  <span>${unread ? "Unread" : "Read"}</span>
                </span>
              </span>
            </button>
            <div class="mail-row-actions" data-oysterun-mail-row-actions="true"${
              selecting ? " hidden" : ""
            }>
              <button
                class="mail-row-menu-button oysterun-more"
                type="button"
                title="Mail actions"
                aria-label="Mail actions for ${esc(item.title)}"
                data-mail-menu-action="open"
                data-mail-id="${esc(mailId)}"
                ${getMailActionBusyAttr(mailId)}
              >
                <span aria-hidden="true">${OYSTERUN_MORE_GLYPH}</span>
              </button>
            </div>
          </article>
        `;
      }

      function getMailRowItem(mailId) {
        const normalizedId = sanitizeRouteText(mailId);
        if (!normalizedId) return null;
        return (
          mailState.itemById.get(normalizedId) ||
          mailState.items.find((item) => item.id === normalizedId) ||
          (mailState.selectedItem?.id === normalizedId
            ? mailState.selectedItem
            : null)
        );
      }

      function closeMailRowActionMenu() {
        const layer = $("mail-row-menu-layer");
        if (layer) {
          layer.classList.add("hidden");
          layer.innerHTML = "";
        }
        mailRowActionMenuState = null;
        document.removeEventListener(
          "click",
          handleMailRowActionMenuDocumentClick,
          true
        );
        document.removeEventListener("keydown", handleMailRowActionMenuKeydown);
      }

      function handleMailRowActionMenuDocumentClick(event) {
        const target = event.target;
        if (!(target instanceof Element)) {
          closeMailRowActionMenu();
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (
          target.closest(".mail-row-menu-panel") ||
          target.closest("[data-mail-menu-action='open']")
        ) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        closeMailRowActionMenu();
      }

      function handleMailRowActionMenuKeydown(event) {
        if (event.key === "Escape") {
          closeMailRowActionMenu();
        }
      }

      function positionMailRowActionMenu(anchorButton) {
        const layer = $("mail-row-menu-layer");
        const panel = layer?.querySelector(".mail-row-menu-panel");
        if (!layer || !panel || !anchorButton) return;
        const rect = anchorButton.getBoundingClientRect();
        const panelWidth = panel.offsetWidth || 190;
        const panelHeight = panel.offsetHeight || 160;
        const edgeInset = 12;
        let left = rect.right - panelWidth;
        left = Math.max(
          edgeInset,
          Math.min(left, window.innerWidth - panelWidth - edgeInset)
        );
        let top = rect.bottom + 6;
        if (top + panelHeight > window.innerHeight - edgeInset) {
          top = rect.top - panelHeight - 6;
        }
        top = Math.max(
          edgeInset,
          Math.min(top, window.innerHeight - panelHeight - edgeInset)
        );
        panel.style.left = `${Math.round(left)}px`;
        panel.style.top = `${Math.round(top)}px`;
      }

      function openMailRowActionMenu(anchorButton, mailId) {
        const normalizedId = sanitizeRouteText(mailId);
        if (!normalizedId) return;
        const item = getMailRowItem(normalizedId);
        if (!item) return;
        const layer = $("mail-row-menu-layer");
        if (!layer) return;
        const alreadyOpen =
          mailRowActionMenuState?.mailId === normalizedId &&
          !layer.classList.contains("hidden");
        closeMailRowActionMenu();
        if (alreadyOpen) return;
        mailRowActionMenuState = { mailId: normalizedId };
        const menuItems = getMailRowActionMenuItems(item);
        layer.innerHTML = `
          <div
            class="mail-row-menu-panel"
            role="menu"
            data-oysterun-mail-row-menu="${esc(normalizedId)}"
          >
            ${menuItems.map(renderMailRowMenuActionButton).join("")}
          </div>
        `;
        layer.classList.remove("hidden");
        positionMailRowActionMenu(anchorButton);
        for (const actionButton of layer.querySelectorAll(
          "[data-mail-menu-item-action]"
        )) {
          actionButton.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            const action = actionButton.getAttribute(
              "data-mail-menu-item-action"
            );
            closeMailRowActionMenu();
            void performMailAction(normalizedId, action || "");
          });
        }
        window.setTimeout(() => {
          document.addEventListener(
            "click",
            handleMailRowActionMenuDocumentClick,
            true
          );
          document.addEventListener("keydown", handleMailRowActionMenuKeydown);
        }, 0);
      }

      function normalizeTrustedMailHref(rawHref) {
        return normalizeMailHref(rawHref, BASE);
      }

      function hasRouteCLeadingUriScheme(value) {
        return /^[A-Za-z][A-Za-z0-9+.-]*:/.test(String(value || "").trim());
      }

      function isRouteCSupportedInternalRichHref(rawHref) {
        const href = String(rawHref || "").trim();
        if (!href || href.startsWith("#")) return true;
        if (/^https?:\/\//i.test(href)) return true;
        let resolved;
        try {
          resolved = new URL(href, BASE);
        } catch {
          return false;
        }
        if (resolved.origin !== BASE) return true;
        return (
          resolved.pathname === "/app/file-preview" ||
          resolved.pathname === "/app/explorer" ||
          resolved.pathname === "/app/unsupported-local-path" ||
          resolved.pathname === MAIL_APP_PAGE_PATH ||
          resolved.pathname.startsWith("/sites/")
        );
      }

      function isRouteCLocalPathLikeHref(rawHref) {
        const href = String(rawHref || "").trim();
        if (!href || href.startsWith("#")) return false;
        if (/^https?:\/\//i.test(href)) return false;
        if (hasRouteCLeadingUriScheme(href)) return false;
        if (href.startsWith("/sites/")) return false;
        if (
          href.startsWith("/app/file-preview?") ||
          href.startsWith("/app/explorer?") ||
          href.startsWith("/app/unsupported-local-path?") ||
          href === MAIL_APP_PAGE_PATH ||
          href.startsWith(`${MAIL_APP_PAGE_PATH}?`)
        ) {
          return false;
        }
        return (
          href.startsWith("/") ||
          href.startsWith("./") ||
          href.startsWith("../") ||
          /^[A-Za-z0-9._~/-]+\/[A-Za-z0-9._~/-]*$/.test(href)
        );
      }

      function getUnsupportedLocalPathFailClosedText(rawHref) {
        const href = String(rawHref || "").trim();
        if (!href) return "";
        if (isRouteCSupportedInternalRichHref(href)) return "";
        return isRouteCLocalPathLikeHref(href) ? href : "";
      }

      function getInteractiveRichHrefRouteSurface(rawHref) {
        const parsed = parseInteractiveRichHref(rawHref);
        if (!parsed) return "";
        if (parsed.kind === "host-site") {
          return isOysterunCapacitorIOSRuntime()
            ? "app_browser"
            : "browser_new_tab";
        }
        if (parsed.kind === "file-preview") return "file_preview";
        if (parsed.kind === "explorer") return "explorer";
        if (parsed.kind === "unsupported-local-path") return "unsupported";
        if (parsed.kind === "app-page") return "app_page";
        return "";
      }

      function isExternalTrustedMailHref(href) {
        return /^https?:\/\//i.test(String(href || ""));
      }

      function getTrustedMailLinkRouteAttrs(href) {
        const routeSurface = getInteractiveRichHrefRouteSurface(href);
        if (!routeSurface) return "";
        return ` data-oysterun-mail-link-route-surface="${esc(
          routeSurface
        )}" data-oysterun-mail-link-target="${esc(href)}"`;
      }

      function renderTrustedMailAnchor(label, href) {
        const safeHref = normalizeTrustedMailHref(href);
        if (!safeHref) {
          const unsupportedText = getUnsupportedLocalPathFailClosedText(href);
          return unsupportedText
            ? `<span data-oysterun-unsupported-local-path="plain-text">${esc(
                unsupportedText
              )}</span>`
            : "";
        }
        const externalAttrs = isExternalTrustedMailHref(safeHref)
          ? ' target="_blank" rel="noopener noreferrer"'
          : "";
        return `<a href="${esc(safeHref)}"${externalAttrs}${getTrustedMailLinkRouteAttrs(
          safeHref
        )}>${esc(label)}</a>`;
      }

      function applyTrustedMailAnchorPolicy(anchor) {
        if (!anchor || anchor.tagName.toLowerCase() !== "a") return;
        const href = anchor.getAttribute("href") || "";
        if (!href) {
          anchor.removeAttribute("target");
          anchor.removeAttribute("rel");
          anchor.removeAttribute("data-oysterun-mail-link-route-surface");
          anchor.removeAttribute("data-oysterun-mail-link-target");
          return;
        }
        const routeSurface = getInteractiveRichHrefRouteSurface(href);
        if (routeSurface) {
          anchor.removeAttribute("target");
          anchor.removeAttribute("rel");
          anchor.setAttribute(
            "data-oysterun-mail-link-route-surface",
            routeSurface
          );
          anchor.setAttribute("data-oysterun-mail-link-target", href);
          return;
        }
        anchor.removeAttribute("data-oysterun-mail-link-route-surface");
        anchor.removeAttribute("data-oysterun-mail-link-target");
        if (isExternalTrustedMailHref(href)) {
          anchor.setAttribute("target", "_blank");
          anchor.setAttribute("rel", "noopener noreferrer");
        } else {
          anchor.removeAttribute("target");
          anchor.removeAttribute("rel");
        }
      }

      function sanitizeTrustedMailHtml(value) {
        const parser = new DOMParser();
        const doc = parser.parseFromString(String(value || ""), "text/html");
        doc
          .querySelectorAll(
            "script,style,iframe,object,embed,form,input,button,textarea,select,meta,base,link"
          )
          .forEach((node) => node.remove());
        doc.body.querySelectorAll("*").forEach((node) => {
          if (node.tagName.toLowerCase() === "a") {
            const unsupportedText = getUnsupportedLocalPathFailClosedText(
              node.getAttribute("href") || ""
            );
            if (unsupportedText) {
              node.replaceWith(doc.createTextNode(unsupportedText));
              return;
            }
          }
          for (const attr of Array.from(node.attributes)) {
            const name = attr.name.toLowerCase();
            if (
              name.startsWith("on") ||
              name === "style" ||
              name === "srcdoc"
            ) {
              node.removeAttribute(attr.name);
              continue;
            }
            if (name === "href" && node.tagName.toLowerCase() === "a") {
              const safeHref = normalizeTrustedMailHref(attr.value);
              if (safeHref) {
                node.setAttribute("href", safeHref);
                if (/^https?:\/\//i.test(safeHref)) {
                  node.setAttribute("target", "_blank");
                  node.setAttribute("rel", "noopener noreferrer");
                }
              } else {
                node.removeAttribute("href");
                node.setAttribute("aria-disabled", "true");
              }
            }
            if (name === "src") {
              const safeSrc = normalizeTrustedMailHref(attr.value);
              if (safeSrc && /^https?:\/\//i.test(safeSrc)) {
                node.setAttribute("src", safeSrc);
              } else {
                node.removeAttribute("src");
              }
            }
          }
          if (node.tagName.toLowerCase() === "a") {
            applyTrustedMailAnchorPolicy(node);
          }
        });
        return doc.body.innerHTML;
      }

      function buildMailHtmlSrcdoc(value) {
        const html = String(value || "");
        if (/<(?:!doctype|html|head|body)\b/i.test(html)) return html;
        return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <style>
      html,
      body {
        margin: 0;
        padding: 0;
        min-width: 0;
        overflow-wrap: anywhere;
        word-break: normal;
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", sans-serif;
        color: #271c12;
        background: transparent;
      }
      img,
      video,
      canvas,
      svg {
        max-width: 100%;
        height: auto;
      }
      /* P740: the table look of a Markdown Mail (MailSurface.css .markdown-doc);
         a wide table scrolls sideways instead of breaking words. */
      table {
        max-width: 100%;
        border-collapse: collapse;
        display: block;
        overflow-x: auto;
      }
      table:not([width]) { width: 100%; }
      /* A table that sets its own width keeps the author's table layout. */
      table[width],
      table[style*="width"] {
        display: table;
      }
      th,
      td {
        border: 1px solid rgba(39, 28, 18, 0.12);
        padding: 8px 10px;
        text-align: left;
        vertical-align: top;
        overflow-wrap: normal;
      }
      th {
        background: rgba(39, 28, 18, 0.06);
      }
      /* P740 option B: other block elements in the Markdown Mail look. */
      p,
      ul,
      ol,
      blockquote,
      pre,
      table,
      h1,
      h2,
      h3,
      h4,
      h5,
      h6 {
        margin: 0 0 8px;
      }
      body > :last-child {
        margin-bottom: 0;
      }
      h1,
      h2,
      h3,
      h4,
      h5,
      h6 {
        line-height: 1.2;
        letter-spacing: -0.03em;
      }
      h1 { font-size: 28px; }
      h2 { font-size: 24px; }
      h3 { font-size: 20px; }
      h4 { font-size: 18px; }
      h5 { font-size: 16px; }
      h6 { font-size: 14px; }
      a {
        color: #2f5e8b;
        text-decoration: underline;
        text-underline-offset: 0.12em;
      }
      ul,
      ol {
        padding-left: 20px;
      }
      li + li {
        margin-top: 6px;
      }
      blockquote {
        padding-left: 14px;
        border-left: 3px solid rgba(185, 99, 53, 0.28);
        color: #7a6651;
      }
      code {
        border-radius: 4px;
        border: 1px solid rgba(92, 112, 136, 0.18);
        background: rgba(17, 24, 34, 0.06);
        padding: 1px 5px;
        font-size: 0.92em;
        font-family: "JetBrains Mono", "SFMono-Regular", monospace;
      }
      pre {
        padding: 14px 16px;
        border-radius: 4px;
        border: 1px solid rgba(92, 112, 136, 0.24);
        background: #111822;
        color: #e6edf5;
        overflow: auto;
        font-family: "JetBrains Mono", "SFMono-Regular", monospace;
        font-size: 12px;
        line-height: 1.6;
        tab-size: 2;
      }
      pre code {
        padding: 0;
        border: none;
        background: transparent;
        color: inherit;
        font-size: inherit;
        white-space: pre;
        overflow-wrap: normal;
      }
    </style>
  </head>
  <body>${html}</body>
</html>`;
      }

      function renderMailBody(item) {
        if (item.body_format === "html") {
          return `
            <div
              class="mail-html-frame-shell"
              data-oysterun-mail-body-format="html"
              data-oysterun-mail-html-sandboxed="true"
            >
              <iframe
                class="mail-html-frame"
                title="Mail HTML body"
                sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
                data-oysterun-mail-html-frame="true"
                srcdoc="${esc(buildMailHtmlSrcdoc(item.body_html))}"
              ></iframe>
            </div>
          `;
        }
        return renderMarkdownDocument(item.body_markdown || "", {
          linkAnnotations: [],
        }).replace(
          'class="markdown-doc rich-text"',
          'class="markdown-doc rich-text" data-oysterun-mail-body-format="markdown"'
        );
      }

      function renderMailLinks(item) {
        const links = Array.isArray(item.links) ? item.links : [];
        if (!links.length) return "";
        const renderedLinks = links
          .map((link) => {
            const label = sanitizeRouteText(link?.label) || "Mail link";
            return renderTrustedMailAnchor(label, link?.href);
          })
          .filter(Boolean)
          .join("");
        if (!renderedLinks) return "";
        return `
          <div class="mail-detail-links rich-text" data-oysterun-mail-links="true">
            ${renderedLinks}
          </div>
        `;
      }

      function renderMailDetail(item) {
        if (!item) {
          return '<div class="empty-state">Mail item not found.</div>';
        }
        const archived = Boolean(item.archived_at);
        const unread = !item.read_at;
        const createdLabel = formatMailTimestamp(item.created_at);
        const tags = item.tags.length ? item.tags.join(", ") : "";
        const metaParts = [
          getMailSourceLabel(item),
          createdLabel,
          item.severity,
          unread ? "Unread" : "Read",
          archived ? "Archived" : "",
          tags,
        ].filter(Boolean);
        return `
          <article
            class="mail-detail"
            data-oysterun-mail-detail-id="${esc(item.id)}"
            data-oysterun-mail-detail-read="${unread ? "false" : "true"}"
            data-oysterun-mail-detail-archived="${archived ? "true" : "false"}"
            data-oysterun-mail-detail-layout="title_meta_body"
          >
            <header class="mail-detail-header">
              <h1 class="mail-detail-title">${esc(item.title)}</h1>
              <div class="mail-detail-meta">
                ${metaParts.map((part) => `<span>${esc(part)}</span>`).join("")}
              </div>
            </header>
            <div
              class="mail-detail-body"
              data-oysterun-mail-detail-renderer="${esc(item.body_format)}"
            >
              ${renderMailBody(item)}
            </div>
            ${renderMailLinks(item)}
          </article>
        `;
      }

      function renderMailView() {
        const listRoot = $("mail-list-root");
        const detailRoot = $("mail-detail-root");
        if (!listRoot || !detailRoot) return;
        const route = normalizeClientRoute(getCurrentRoute());
        renderMailFilterBar();
        if (mailState.error !== lastPresentedError) {
          lastPresentedError = mailState.error || "";
          if (lastPresentedError) showToast(lastPresentedError, true);
        }
        if (mailState.status !== lastPresentedStatus) {
          lastPresentedStatus = mailState.status || "";
          if (lastPresentedStatus) showToast(lastPresentedStatus);
        }
        const showingDetail = route.screen === "mail" && Boolean(route.mailId);
        listRoot.classList.toggle("hidden", showingDetail);
        $("mail-filter-bar")?.classList.toggle("hidden", showingDetail);
        detailRoot.classList.toggle("hidden", !showingDetail);
        if (showingDetail) {
          if (mailState.detailLoading && mailState.selectedId === route.mailId) {
            detailRoot.innerHTML = '<div class="empty-state">Loading mail...</div>';
          } else {
            const item =
              mailState.selectedItem ||
              mailState.itemById.get(route.mailId) ||
              null;
            detailRoot.innerHTML = renderMailDetail(item);
            hydrateRichContent(detailRoot);
            hydrateMailHtmlFrames(detailRoot);
          }
          return;
        }
        if (mailState.listLoading) {
          listRoot.innerHTML = '<div class="empty-state">Loading mail...</div>';
          return;
        }
        if (!mailState.items.length) {
          listRoot.innerHTML = `
            <div class="empty-state sessions-empty-state">
              <div>
                <strong>No ${esc(normalizeMailFilter(mailState.filter))} mail</strong>
                <div class="empty-copy">Scheduler and agent updates appear here.</div>
              </div>
            </div>
          `;
          return;
        }
        pruneMailSelection();
        listRoot.innerHTML = `
          <section class="session-list-section mail-section">
            <div class="session-section-header">
              MAIL
              <span>${mailState.items.length} SHOWN · ${esc(
                normalizeMailFilter(mailState.filter).toUpperCase()
              )}</span>
            </div>
            <div class="session-section-rows">
              ${mailState.items.map(renderMailRow).join("")}
            </div>
          </section>
        `;
      }

      async function refreshMailUnreadCount(opts = {}) {
        const readToken = beginMailUnreadRead();
        const shouldBroadcast = opts.broadcast === true;
        try {
          const data = await apiWithAuthRetry("GET", "/mail/unread-count");
          if (!live) return;
          const nextCount = Math.max(0, Number(data.unread_count) || 0);
          const accepted = commitMailUnreadRead(readToken, nextCount, {
            broadcast: shouldBroadcast,
          });
          if (accepted) {
            mailState = {
              ...mailState,
              unreadCount: nextCount,
            };
          } else if (shouldBroadcast && opts._reconcileAttempt !== true) {
            // A concurrent mutation or cross-tab update landed while this mutation-triggered
            // count GET was in flight; discard the stale count and reconcile once against Host truth.
            await refreshMailUnreadCount({
              quiet: true,
              broadcast: true,
              _reconcileAttempt: true,
            });
          }
        } catch (err) {
          if (!live || err?.message === "Superseded Mail route") return;
          if (opts.quiet !== true) {
            mailState = {
              ...mailState,
              error: oysterunTranslateUserError(err, { fallback: "Could not load unread mail count." }),
            };
            renderMailView();
          }
        }
      }

      async function loadMailList({ filter = "inbox", force = false } = {}) {
        const normalizedFilter = normalizeMailFilter(filter);
        if (
          !force &&
          mailState.listLoaded &&
          mailState.filter === normalizedFilter
        ) {
          renderMailView();
          void refreshMailUnreadCount({ quiet: true });
          return;
        }
        mailState = {
          ...mailState,
          filter: normalizedFilter,
          selectedId: "",
          selectedItem: null,
          listLoading: true,
          status: "",
          error: "",
        };
        renderMailView();
        try {
          const params = new URLSearchParams({
            filter: normalizedFilter,
            limit: String(MAIL_LIST_LIMIT),
          });
          const data = await apiWithAuthRetry(
            "GET",
            `/mail/items?${params.toString()}`
          );
          const items = rememberMailItems(data.items || []);
          mailState = {
            ...mailState,
            filter: normalizedFilter,
            items,
            listLoaded: true,
            listLoading: false,
            error: "",
          };
          renderMailView();
          void refreshMailUnreadCount({ quiet: true });
        } catch (err) {
          if (!live || err?.message === "Superseded Mail route") return;
          mailState = {
            ...mailState,
            listLoading: false,
            error: oysterunTranslateUserError(err, { fallback: "Could not load Mail." }),
          };
          renderMailView();
        }
      }

      async function updateMailItemState(
        mail,
        { refreshCount = true, broadcastCount = false } = {}
      ) {
        const normalized = rememberMailItem(mail);
        if (!normalized) return null;
        const existingIndex = mailState.items.findIndex(
          (item) => item.id === normalized.id
        );
        const nextItems = mailState.items.filter(
          (item) => item.id !== normalized.id
        );
        if (shouldShowMailItemForFilter(normalized)) {
          if (existingIndex >= 0) nextItems.splice(existingIndex, 0, normalized);
          else nextItems.unshift(normalized);
        }
        mailState = {
          ...mailState,
          items: nextItems,
          selectedItem:
            mailState.selectedId === normalized.id
              ? normalized
              : mailState.selectedItem,
        };
        if (refreshCount) {
          await refreshMailUnreadCount({ quiet: true, broadcast: broadcastCount });
        }
        return normalized;
      }

      async function loadMailDetail(mailId) {
        const normalizedId = sanitizeRouteText(mailId);
        if (!normalizedId) return;
        mailState = {
          ...mailState,
          selectedId: normalizedId,
          selectedItem: mailState.itemById.get(normalizedId) || null,
          detailLoading: true,
          status: "",
          error: "",
        };
        renderMailView();
        try {
          const data = await apiWithAuthRetry(
            "GET",
            `/mail/items/${encodeURIComponent(normalizedId)}`
          );
          let item = rememberMailItem(data.mail);
          if (item && !item.read_at) {
            beginMailUnreadMutation();
            const readData = await apiWithAuthRetry(
              "POST",
              `/mail/items/${encodeURIComponent(normalizedId)}/read`
            );
            item = await updateMailItemState(readData.mail, { broadcastCount: true });
          }
          mailState = {
            ...mailState,
            selectedId: normalizedId,
            selectedItem: item,
            detailLoading: false,
            error: "",
          };
          renderMailView();
        } catch (err) {
          if (!live || err?.message === "Superseded Mail route") return;
          mailState = {
            ...mailState,
            detailLoading: false,
            error: oysterunTranslateUserError(err, { fallback: "Could not load Mail item." }),
          };
          renderMailView();
        }
      }

      async function copyMailLink(mailId) {
        const normalizedId = sanitizeRouteText(mailId);
        if (!normalizedId) return;
        const link = new URL(
          serializeClientRoute(buildMailDetailRoute(normalizedId)),
          BASE
        ).toString();
        await writeTextToClipboard(link);
        showToast("Copied mail link");
      }

      async function performMailAction(mailId, action) {
        const normalizedId = sanitizeRouteText(mailId);
        if (!normalizedId || !action) return;
        if (action === "open") {
          void navigateToRoute(buildMailDetailRoute(normalizedId));
          return;
        }
        if (action === "copy") {
          try {
            await copyMailLink(normalizedId);
          } catch (err) {
          if (!live || err?.message === "Superseded Mail route") return;
            showToast(oysterunTranslateUserError(err, { fallback: "Could not copy mail link." }), true, 4200);
          }
          return;
        }
        if (action === "delete") {
          if (!(await runtime.ask({ title: "Delete this Mail item?", action: "Delete", danger: true }))) return;
        }
        mailState = {
          ...mailState,
          actionBusyId: normalizedId,
          status: "",
          error: "",
        };
        renderMailView();
        try {
          if (action === "delete") {
            beginMailUnreadMutation();
            await apiWithAuthRetry(
              "DELETE",
              `/mail/items/${encodeURIComponent(normalizedId)}`
            );
            mailState.itemById.delete(normalizedId);
            mailState = {
              ...mailState,
              items: mailState.items.filter((item) => item.id !== normalizedId),
              selectedItem: null,
              selectedId:
                mailState.selectedId === normalizedId
                  ? ""
                  : mailState.selectedId,
              actionBusyId: "",
              status: "Mail item deleted.",
            };
            await refreshMailUnreadCount({ quiet: true, broadcast: true });
            if (normalizeClientRoute(getCurrentRoute()).mailId === normalizedId) {
              await navigateToRoute(buildMailRoute({ filter: mailState.filter }), {
                replaceHistory: true,
              });
            } else {
              renderMailView();
            }
            return;
          }
          if (!["read", "unread", "archive", "unarchive"].includes(action)) {
            throw new Error("Unsupported Mail action.");
          }
          beginMailUnreadMutation();
          const data = await apiWithAuthRetry(
            "POST",
            `/mail/items/${encodeURIComponent(normalizedId)}/${action}`
          );
          await updateMailItemState(data.mail, { broadcastCount: true });
          mailState = {
            ...mailState,
            actionBusyId: "",
            status: "Mail item updated.",
          };
          renderMailView();
        } catch (err) {
          if (err?.message === "Superseded Mail route") {
            if (mailState.actionBusyId === normalizedId) {
              mailState = { ...mailState, actionBusyId: "" };
            }
            return;
          }
          if (!live) return;
          mailState = {
            ...mailState,
            actionBusyId: "",
            error: oysterunTranslateUserError(err, { fallback: "Could not update Mail item." }),
          };
          renderMailView();
        }
      }

      function publishMailSelection() {
        const shown = mailState.items.filter((item) => selection.ids.has(item.id));
        runtime.onSelectionChange?.({
          active: selection.active,
          count: shown.length,
          total: mailState.items.length,
          busy: selection.busy,
          allArchived: shown.length > 0 && shown.every((item) => Boolean(item.archived_at)),
        });
      }

      function pruneMailSelection() {
        const shown = new Set(mailState.items.map((item) => item.id));
        for (const id of [...selection.ids]) if (!shown.has(id)) selection.ids.delete(id);
        publishMailSelection();
      }

      function setMailSelection(next) {
        selection = { ...selection, ...next };
        publishMailSelection();
        renderMailView();
      }

      function startMailSelection(mailId = "") {
        if (route.mailId) return;
        closeMailRowActionMenu();
        setMailSelection({ active: true, ids: new Set(mailId ? [mailId] : []) });
      }

      function cancelMailSelection() {
        if (!selection.active || selection.busy) return;
        setMailSelection({ active: false, ids: new Set() });
      }

      function toggleMailSelection(mailId) {
        if (!selection.active || selection.busy || !mailId) return;
        const ids = new Set(selection.ids);
        if (ids.has(mailId)) ids.delete(mailId);
        else ids.add(mailId);
        setMailSelection({ ids });
      }

      // Select all = the mails shown in the current filter (P587 Owner decision).
      function selectAllShownMail() {
        if (!selection.active || selection.busy) return;
        setMailSelection({ ids: new Set(mailState.items.map((item) => item.id)) });
      }

      // The existing per-mail actions, applied to every selected mail; Delete keeps its confirmation.
      async function performBulkMailAction(action) {
        if (!selection.active || selection.busy) return;
        const targets = mailState.items.filter((item) => selection.ids.has(item.id));
        if (!targets.length) return;
        if (!["read", "unread", "archive", "unarchive", "delete"].includes(action)) {
          throw new Error(`Unsupported bulk Mail action: ${action}`);
        }
        if (action === "delete") {
          const question =
            targets.length === 1
              ? "Delete this Mail item?"
              : `Delete ${targets.length} Mail items?`;
          if (!(await runtime.ask({ title: question, action: "Delete", danger: true }))) return;
        }
        const pending = targets.filter((item) => {
          if (action === "read") return !item.read_at;
          if (action === "unread") return Boolean(item.read_at);
          if (action === "archive") return !item.archived_at;
          if (action === "unarchive") return Boolean(item.archived_at);
          return true;
        });
        const ticket = generation;
        setMailSelection({ busy: true });
        let failed = 0;
        let firstError = "";
        // P606: one Host request for every selected item, then one list and count update.
        let data = null;
        let bulkMutationToken = null;
        if (pending.length) {
          bulkMutationToken = beginMailUnreadMutation();
          try {
            data = await apiWithAuthRetry("POST", "/mail/items/bulk", {
              action,
              ids: pending.map((item) => item.id),
            });
          } catch (err) {
            if (!live || ticket !== generation || err?.message === "Superseded Mail route") return;
            failed = pending.length;
            firstError = oysterunTranslateUserError(err, { fallback: "Could not update Mail item." });
          }
        }
        if (!live || ticket !== generation) return;
        if (data) {
          for (const result of data.results) {
            if (!result.ok) {
              failed += 1;
              if (!firstError) {
                if (result.not_found) {
                  firstError = "That mail item could not be found.";
                } else {
                  const rawBulkErr = typeof result.error === "string" && /^Mail item not found\b/i.test(result.error)
                    ? "Mail item not found"
                    : result.error;
                  firstError = oysterunTranslateUserError(rawBulkErr, { fallback: "Could not update Mail item." });
                }
              }
            }
            if ((!result.ok && result.not_found) || (result.ok && action === "delete")) {
              mailState.itemById.delete(result.id);
              mailState = {
                ...mailState,
                items: mailState.items.filter((entry) => entry.id !== result.id),
              };
            } else if (result.ok) {
              await updateMailItemState(result.mail, { refreshCount: false });
            }
          }
          const bulkCount = Math.max(0, Number(data.unread_count) || 0);
          const committed =
            bulkMutationToken !== null &&
            commitMailUnreadMutation(bulkMutationToken, bulkCount, { broadcast: true });
          if (committed) {
            mailState = { ...mailState, unreadCount: bulkCount };
          } else {
            await refreshMailUnreadCount({ quiet: true, broadcast: true });
          }
        } else {
          await refreshMailUnreadCount({ quiet: true, broadcast: true });
        }
        if (!live || ticket !== generation) return;
        const done = pending.length - failed;
        const noun = (count) => (count === 1 ? "Mail item" : "Mail items");
        const bulkErrorMessage = !failed
          ? ""
          : firstError === OYSTERUN_TRAFFIC_LIMIT_MESSAGE
          ? firstError
          : `Could not ${action === "delete" ? "delete" : "update"} ${failed} of ${pending.length} ${noun(
              pending.length
            )}: ${firstError}`;
        mailState = {
          ...mailState,
          status: failed
            ? ""
            : action === "delete"
            ? `${done} ${noun(done)} deleted.`
            : `${targets.length} ${noun(targets.length)} updated.`,
          error: bulkErrorMessage,
        };
        selection = { active: false, ids: new Set(), busy: false };
        publishMailSelection();
        renderMailView();
      }

      // Phone: a long press on a mail enters Select mode with that mail selected.
      const LONG_PRESS_MS = 500;
      function clearMailLongPress() {
        if (longPress) window.clearTimeout(longPress.timer);
        longPress = null;
      }
      function handleMailPointerDown(event) {
        if (event.pointerType !== "touch" || selection.active || route.mailId) return;
        const main = event.target instanceof Element ? event.target.closest("[data-mail-action='open'][data-mail-id]") : null;
        if (!main || !root.contains(main)) return;
        clearMailLongPress();
        const mailId = main.getAttribute("data-mail-id") || "";
        longPress = {
          x: event.clientX,
          y: event.clientY,
          fired: false,
          timer: window.setTimeout(() => {
            if (!longPress) return;
            longPress.fired = true;
            startMailSelection(mailId);
          }, LONG_PRESS_MS),
        };
      }
      function handleMailPointerMove(event) {
        if (!longPress || longPress.fired) return;
        if (Math.hypot(event.clientX - longPress.x, event.clientY - longPress.y) > 10) clearMailLongPress();
      }
      function handleMailPointerEnd() {
        if (!longPress) return;
        if (!longPress.fired) {
          clearMailLongPress();
          return;
        }
        // Only the click that ends this press is swallowed; a later tap toggles normally.
        const ended = longPress;
        window.setTimeout(() => {
          if (longPress === ended) longPress = null;
        }, 400);
      }
      function handleMailContextMenu(event) {
        if (longPress) event.preventDefault();
      }
      function handleMailSelectionKeydown(event) {
        if (event.key === "Escape" && selection.active && !mailRowActionMenuState) cancelMailSelection();
      }

      function handleMailClick(event) {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return false;
        const topbarMenuButton = target.closest(
          "#topbar-mail-actions-btn[data-mail-menu-action='open']"
        );
        if (topbarMenuButton) {
          event.preventDefault();
          event.stopPropagation();
          openMailRowActionMenu(
            topbarMenuButton,
            topbarMenuButton.getAttribute("data-mail-id") || ""
          );
          return true;
        }
        if (!$("mail-view")?.contains(target)) return false;
        if (longPress?.fired) {
          // The click that ends a long press only enters Select mode; it does not toggle or open.
          clearMailLongPress();
          event.preventDefault();
          event.stopPropagation();
          return true;
        }
        const selectBox = target.closest("[data-mail-select-id]");
        if (selectBox) {
          event.preventDefault();
          event.stopPropagation();
          toggleMailSelection(selectBox.getAttribute("data-mail-select-id") || "");
          return true;
        }
        const toggleRow = target.closest("[data-mail-action='toggle-select'][data-mail-id]");
        if (toggleRow) {
          event.preventDefault();
          event.stopPropagation();
          toggleMailSelection(toggleRow.getAttribute("data-mail-id") || "");
          return true;
        }
        const filterButton = target.closest("[data-mail-filter]");
        if (filterButton) {
          event.preventDefault();
          event.stopPropagation();
          closeMailRowActionMenu();
          void navigateToRoute(
            buildMailRoute({
              filter: filterButton.getAttribute("data-mail-filter") || "inbox",
            })
          );
          return true;
        }
        const menuButton = target.closest("[data-mail-menu-action='open']");
        if (menuButton) {
          event.preventDefault();
          event.stopPropagation();
          openMailRowActionMenu(
            menuButton,
            menuButton.getAttribute("data-mail-id") || ""
          );
          return true;
        }
        const actionButton = target.closest("[data-mail-action][data-mail-id]");
        if (!actionButton) return false;
        event.preventDefault();
        event.stopPropagation();
        closeMailRowActionMenu();
        void performMailAction(
          actionButton.getAttribute("data-mail-id") || "",
          actionButton.getAttribute("data-mail-action") || ""
        );
        return true;
      }


      function parseInteractiveRichHref(rawHref) {
        const href = String(rawHref || "").trim();
        if (!href) return null;
        let resolvedUrl;
        try {
          resolvedUrl = new URL(href, BASE);
        } catch {
          return null;
        }
        const normalizedPath = `${resolvedUrl.pathname}${resolvedUrl.search}`;
        if (
          resolvedUrl.origin === BASE &&
          resolvedUrl.pathname === "/app/file-preview"
        ) {
          const path = resolvedUrl.searchParams.get("path") || "";
          if (!path) return null;
          return {
            kind: "file-preview",
            path,
            mode: resolvedUrl.searchParams.get("mode") || "rendered",
          };
        }
        if (
          resolvedUrl.origin === BASE &&
          resolvedUrl.pathname === "/app/explorer"
        ) {
          const path = resolvedUrl.searchParams.get("path") || "";
          if (!path) return null;
          return {
            kind: "explorer",
            path,
            query: resolvedUrl.searchParams.get("q") || "",
          };
        }
        if (
          resolvedUrl.origin === BASE &&
          resolvedUrl.pathname === "/app/unsupported-local-path"
        ) {
          return {
            kind: "unsupported-local-path",
          };
        }
        if (
          resolvedUrl.origin === BASE &&
          resolvedUrl.pathname === MAIL_APP_PAGE_PATH
        ) {
          return {
            kind: "app-page",
            targetPath: normalizedPath,
          };
        }
        if (
          resolvedUrl.origin === BASE &&
          resolvedUrl.pathname.startsWith("/sites/")
        ) {
          return {
            kind: "host-site",
            targetPath: normalizedPath,
            hash: resolvedUrl.hash || "",
          };
        }
        return null;
      }


      function getInteractiveRichHrefRouteSurface(rawHref) {
        const parsed = parseInteractiveRichHref(rawHref);
        if (!parsed) return "";
        if (parsed.kind === "host-site") {
          return isOysterunCapacitorIOSRuntime()
            ? "app_browser"
            : "browser_new_tab";
        }
        if (parsed.kind === "file-preview") return "file_preview";
        if (parsed.kind === "explorer") return "explorer";
        if (parsed.kind === "unsupported-local-path") return "unsupported";
        if (parsed.kind === "app-page") return "app_page";
        return "";
      }


      function resizeMailHtmlFrame(frame) {
        if (!frame) return;
        let doc;
        try {
          doc = frame.contentDocument;
        } catch {
          return;
        }
        if (!doc) return;
        const bodyHeight = doc.body?.scrollHeight || 0;
        const documentHeight = doc.documentElement?.scrollHeight || 0;
        const height = Math.max(360, bodyHeight, documentHeight);
        frame.style.height = `${Math.ceil(height)}px`;
      }


      // Kept outside the Mail's DOM: the Mail HTML must not be able to preset it.
      const mailSiteLinks = new WeakMap();
      const mailSiteOpens = new Map();
      const mailSiteHrefs = new WeakMap();
      const MAIL_SITE_OPEN_HASH = "#oysterun-mail-open-";
      // A Host may add the trailing slash of a website folder on load.
      const mailSiteHrefKey = (href) => {
        const url = new URL(href, window.location.origin);
        return `${url.origin}${url.pathname.replace(/\/+$/, "")}${url.search}`;
      };

      function applyMailSiteLink(frame, anchor) {
        const { target, nonce, appPage } = mailSiteLinks.get(anchor);
        if (runtime.internalBrowser()) {
          // The App link loads in this frame; the parent, which runs scripts,
          // sees the nonce on the frame load and opens the Browser page.
          mailSiteOpens.set(nonce, target);
          anchor.setAttribute("href", `${target.split("#")[0]}${MAIL_SITE_OPEN_HASH}${nonce}`);
          anchor.setAttribute("target", "_self");
          return;
        }
        // P613: on desktop a plain click loads the clean link in this frame and
        // the parent opens it in this page; a modifier or middle click opens the
        // same clean link in a new tab. Without allow-scripts the sandbox also
        // refuses a meta refresh, so only a click on a link moves this frame.
        if (!appPage) {
          // P687: on desktop a website opens in a new tab (P457).
          anchor.setAttribute("href", runtime.siteLink(target, route.mailId).href);
          anchor.setAttribute("target", "_blank");
          anchor.setAttribute("rel", "noopener noreferrer");
          return;
        }
        const href = target;
        if (!mailSiteHrefs.has(frame)) mailSiteHrefs.set(frame, new Map());
        mailSiteHrefs.get(frame).set(mailSiteHrefKey(href), target);
        anchor.setAttribute("href", href);
        anchor.setAttribute("target", "_self");
      }

      function readMailSiteFrameOpen(frame) {
        let location;
        try {
          location = frame.contentWindow?.location;
        } catch {
          return undefined;
        }
        if (!location || location.protocol === "about:") return undefined;
        const hash = location.hash || "";
        if (hash.startsWith(MAIL_SITE_OPEN_HASH)) {
          const nonce = hash.slice(MAIL_SITE_OPEN_HASH.length);
          const target = mailSiteOpens.get(nonce);
          if (target) mailSiteOpens.delete(nonce);
          return target;
        }
        return mailSiteHrefs.get(frame)?.get(mailSiteHrefKey(location.href));
      }

      function openMailSiteFromFrame(frame) {
        const target = readMailSiteFrameOpen(frame);
        if (!target) return false;
        const restoreMail = () => frame.setAttribute("srcdoc", frame.getAttribute("srcdoc") || "");
        // P695: on desktop this page leaves the Mail; reloading the frame after
        // that adds a history entry, so one Back would not return to the Mail.
        // Restore the Mail in the frame only when this page stayed on it.
        if (runtime.internalBrowser()) restoreMail();
        const mailAddress = window.location.pathname;
        const ticket = generation;
        void runtime.openRichLink(target, route.mailId).catch((err) => {
          if (!live || ticket !== generation || err?.message === "Superseded Mail route") return;
          showBanner(oysterunTranslateUserError(err, { fallback: "Could not open link." }), true);
        }).finally(() => {
          if (!runtime.internalBrowser() && window.location.pathname === mailAddress) restoreMail();
        });
        return true;
      }

      function normalizeMailHtmlFrameLinks(frame) {
        let doc;
        try {
          doc = frame.contentDocument;
        } catch {
          return;
        }
        if (!doc?.body) return;
        doc.querySelectorAll("a[href]").forEach((anchor) => {
          if (mailSiteLinks.has(anchor)) {
            applyMailSiteLink(frame, anchor);
            return;
          }
          const rawHref = anchor.getAttribute("href") || "";
          const unsupportedText = getUnsupportedLocalPathFailClosedText(rawHref);
          if (unsupportedText) {
            anchor.replaceWith(doc.createTextNode(unsupportedText));
            return;
          }
          const safeHref = normalizeTrustedMailHref(rawHref);
          if (!safeHref) {
            anchor.removeAttribute("href");
            anchor.setAttribute("aria-disabled", "true");
            return;
          }
          anchor.setAttribute("href", safeHref);
          applyTrustedMailAnchorPolicy(anchor);
          // P457: WebKit runs no listener in this script-free frame, so a site
          // link carries its destination; a click needs no script.
          // P605 (Owner walk 2026-11-19): a Scheduler link (the failure Mail's "Open this
          // schedule's runs") opens the same way, inside the App or in a new tab.
          const safeKind = parseInteractiveRichHref(safeHref)?.kind;
          // P695: file preview and Explorer use the same frame-load path, so
          // they stay in Oysterun in WebKit too.
          const samePage = MAIL_SAME_PAGE_KINDS.includes(safeKind);
          if ((safeKind === "host-site" && runtime.siteLink) || samePage) {
            mailSiteLinks.set(anchor, {
              appPage: samePage,
              target: safeHref,
              nonce: Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(36)).join(""),
            });
            applyMailSiteLink(frame, anchor);
            return;
          }
          if (anchor.dataset.boundMailHtmlLink === "true") return;
          anchor.dataset.boundMailHtmlLink = "true";
          anchor.addEventListener("click", (event) => {
            const parsed = parseInteractiveRichHref(
              anchor.getAttribute("href") || anchor.href || ""
            );
            if (!parsed) return;
            event.preventDefault();
            event.stopPropagation();
            const ticket = generation;
            void handleInteractiveRichLinkClick(anchor, event).catch((err) => {
              if (!live || ticket !== generation || err?.message === "Superseded Mail route") return;
              showBanner(oysterunTranslateUserError(err, { fallback: "Could not open link." }), true);
            });
          });
        });
      }


      function hydrateMailHtmlFrame(frame) {
        if (!frame || frame.dataset.boundMailHtmlFrame === "true") return;
        frame.dataset.boundMailHtmlFrame = "true";
        const applyFramePolicy = () => {
          if (openMailSiteFromFrame(frame)) return;
          normalizeMailHtmlFrameLinks(frame);
          resizeMailHtmlFrame(frame);
          let doc;
          try {
            doc = frame.contentDocument;
          } catch {
            return;
          }
          doc?.querySelectorAll("img,video").forEach((media) => {
            if (media.dataset.boundMailHtmlResize === "true") return;
            media.dataset.boundMailHtmlResize = "true";
            media.addEventListener("load", () => resizeMailHtmlFrame(frame));
            media.addEventListener("error", () => resizeMailHtmlFrame(frame));
          });
          window.setTimeout(() => resizeMailHtmlFrame(frame), 100);
          window.setTimeout(() => resizeMailHtmlFrame(frame), 600);
          window.setTimeout(() => resizeMailHtmlFrame(frame), 1600);
        };
        frame.addEventListener("load", applyFramePolicy);
        window.setTimeout(applyFramePolicy, 0);
      }


      function hydrateMailHtmlFrames(root) {
        if (!root) return;
        root
          .querySelectorAll("iframe[data-oysterun-mail-html-frame='true']")
          .forEach((frame) => hydrateMailHtmlFrame(frame));
      }


      function configureMarkdownLinkRule(renderer) {
        const replaceInvalidLocalPathLinks = (tokens) => {
          if (!Array.isArray(tokens)) return;
          for (let index = 0; index < tokens.length; index += 1) {
            const token = tokens[index];
            if (Array.isArray(token.children)) {
              replaceInvalidLocalPathLinks(token.children);
            }
            if (token.type !== "link_open") continue;
            const hrefIndex = token.attrIndex("href");
            if (hrefIndex < 0) continue;
            const failClosedText = getUnsupportedLocalPathFailClosedText(
              token.attrs[hrefIndex][1]
            );
            if (!failClosedText) continue;
            let depth = 0;
            let closeIndex = -1;
            for (let scan = index; scan < tokens.length; scan += 1) {
              if (tokens[scan].type === "link_open") depth += 1;
              if (tokens[scan].type === "link_close") depth -= 1;
              if (depth === 0) {
                closeIndex = scan;
                break;
              }
            }
            token.type = "text";
            token.tag = "";
            token.nesting = 0;
            token.attrs = null;
            token.content = failClosedText;
            token.children = null;
            token.markup = "";
            token.info = "";
            token.meta = {
              ...(token.meta || {}),
              oysterun_invalid_local_path_fail_closed: true,
            };
            if (closeIndex > index) {
              tokens.splice(index + 1, closeIndex - index);
            }
          }
        };
        if (renderer.core?.ruler?.after) {
          renderer.core.ruler.after(
            "inline",
            "oysterun_invalid_local_path_fail_closed",
            (state) => {
              replaceInvalidLocalPathLinks(state.tokens);
            }
          );
        }
        const defaultLinkOpen =
          renderer.renderer.rules.link_open ||
          ((tokens, idx, options, env, self) =>
            self.renderToken(tokens, idx, options));
        renderer.renderer.rules.link_open = (
          tokens,
          idx,
          options,
          env,
          self
        ) => {
          const token = tokens[idx];
          const targetIndex = token.attrIndex("target");
          if (targetIndex < 0) token.attrPush(["target", "_blank"]);
          else token.attrs[targetIndex][1] = "_blank";
          const relIndex = token.attrIndex("rel");
          if (relIndex < 0) token.attrPush(["rel", "noopener noreferrer"]);
          else token.attrs[relIndex][1] = "noopener noreferrer";
          return defaultLinkOpen(tokens, idx, options, env, self);
        };
      }


      function esc(value) {
        return String(value ?? "")
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;");
      }


  const originalRenderMailView = renderMailView;
  renderMailView = () => {
    if(!live) return;
    originalRenderMailView();
    const actions=$('topbar-mail-actions-btn');
    if(actions){actions.classList.toggle('hidden', !route.mailId);actions.dataset.mailId=route.mailId;actions.disabled=mailState.actionBusyId === route.mailId;}
  };
  const click = event => handleMailClick(event);
  root.addEventListener('click',click);
  root.addEventListener('pointerdown',handleMailPointerDown);
  root.addEventListener('pointermove',handleMailPointerMove);
  root.addEventListener('pointerup',handleMailPointerEnd);
  root.addEventListener('pointercancel',handleMailPointerEnd);
  root.addEventListener('contextmenu',handleMailContextMenu);
  document.addEventListener('keydown',handleMailSelectionKeydown);
  return {
    async enter(next) {
      generation += 1; route = {...next,screen:'mail',filter:normalizeMailFilter(next.filter)};
      closeMailRowActionMenu();
      if(route.mailId && selection.active){selection={active:false,ids:new Set(),busy:false};publishMailSelection();}
      else if(selection.busy){selection={...selection,busy:false};publishMailSelection();}
      if(route.mailId) {
        const ticket = generation;
        await loadOysterunKnownHostOrigins();
        if (live && generation === ticket) await loadMailDetail(route.mailId);
      } else await loadMailList({filter:route.filter,force:true});
    },
    refreshAfterNotification() {
      invalidateMailUnreadReads();
      void refreshMailUnreadCount({quiet:true});
      if(!route.mailId) void loadMailList({filter:mailState.filter,force:true});
    },
    refreshSiteLinks() {
      root.querySelectorAll("iframe[data-oysterun-mail-html-frame='true']").forEach(normalizeMailHtmlFrameLinks);
    },
    backPath: () => serializeClientRoute(buildMailRoute({filter:mailState.filter})),
    startSelection: () => startMailSelection(),
    cancelSelection: () => cancelMailSelection(),
    selectAll: () => selectAllShownMail(),
    bulkAction: action => performBulkMailAction(action),
    refreshAvatars() { if(!route.mailId && mailState.listLoaded) renderMailView(); },
    dispose() {
      live=false;generation+=1;stopUnreadSync();stopUnreadConflictReconcile();closeMailRowActionMenu();clearMailLongPress();
      root.removeEventListener('click',click);
      root.removeEventListener('pointerdown',handleMailPointerDown);
      root.removeEventListener('pointermove',handleMailPointerMove);
      root.removeEventListener('pointerup',handleMailPointerEnd);
      root.removeEventListener('pointercancel',handleMailPointerEnd);
      root.removeEventListener('contextmenu',handleMailContextMenu);
      document.removeEventListener('keydown',handleMailSelectionKeydown);
    },
  };
}
