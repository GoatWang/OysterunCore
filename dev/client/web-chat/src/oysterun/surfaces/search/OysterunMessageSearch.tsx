import { OysterunChevron, OysterunEmptyState } from '../../OysterunControls';
import { recordOysterunHostTelemetryFeature } from '../../OysterunHostClient';
import { OYSTERUN_TRAFFIC_LIMIT_MESSAGE } from '../../oysterunTrafficLimit';
import { oysterunHostActionErrorText } from '../../oysterunUserError';
import { createConnectivityRandomId } from '../../../../../connectivity/random-id.mjs';
/* eslint-disable react/destructuring-assignment */
// P398: Message Search across all Sessions or one Session (proposal
// 20261025_0, final draft p398-final-draft-20261028 sections 2 and 4; Owner
// Q9 A, Q11 A). Results come from the Host (GET /sessions/messages/search),
// so they render without the other Sessions' Matrix rooms; the cards keep
// today's look through the same message renderer.
import React, {
  MouseEventHandler,
  RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Avatar,
  Box,
  Chip,
  config,
  Header,
  Icon,
  Icons,
  Line,
  Menu,
  MenuItem,
  PopOut,
  RectCords,
  Spinner,
  Text,
  toRem,
} from 'folds';
import FocusTrap from 'focus-trap-react';
import { createClient, MatrixClient } from 'matrix-js-sdk';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { HTMLReactParserOptions } from 'html-react-parser';
import { Opts as LinkifyOpts } from 'linkifyjs';
import { getProviderAvatar } from '../../../../../provider-avatars/provider-avatar.mjs';
import { SequenceCard } from '../../../app/components/sequence-card';
import { ContainerColor } from '../../../app/styles/ContainerColor.css';
import { SearchInput } from '../../../app/features/message-search/SearchInput';
import { MatrixClientProvider, useOptionalMatrixClient } from '../../../app/hooks/useMatrixClient';
import { useSetting } from '../../../app/state/hooks/settings';
import { settingsAtom } from '../../../app/state/settings';
import { stopPropagation } from '../../../app/utils/keyboard';
import {
  getReactCustomHtmlParser,
  LINKIFY_OPTS,
  makeHighlightRegex,
} from '../../../app/plugins/react-custom-html-parser';
import { useMatrixEventRenderer } from '../../../app/hooks/useMatrixEventRenderer';
import { GetContentCallback, MessageEvent } from '../../../types/matrix/room';
import {
  AvatarBase,
  ModernLayout,
  RedactedContent,
  Time,
  Username,
  UsernameBold,
} from '../../../app/components/message';
import { RenderMessageContent } from '../../../app/components/RenderMessageContent';
import { UserAvatar } from '../../../app/components/user-avatar';
import colorMXID from '../../../util/colorMXID';
import * as customHtmlCss from '../../../app/styles/CustomHtml.css';
import { getMxIdLocalPart } from '../../../app/utils/matrix';
import {
  getOysterunSessionDataSnapshot,
  requestOysterunSessionSurface,
} from '../../OysterunHostClient';
import { resolveOysterunShellNotice, showOysterunShellNotice } from '../../OysterunShellNotice';
import { useOysterunInlineLinkHandlers } from '../../useOysterunInlineLinkHandlers';
import type { OysterunMessageSearchScope } from '../../messageSearchPaths';
import {
  folderLabel,
  formatExpanded,
  optionLabel,
  parseExpanded,
  SEARCH_DATE_OPTIONS,
  SEARCH_PROVIDER_OPTIONS,
  SEARCH_SENDER_OPTIONS,
  searchSinceMs,
  stoppedLabel,
} from './messageSearchState';
import {
  BackgroundSearchJob,
  collectBackgroundSearch,
  isExpectedBackgroundSearchStop,
} from './backgroundMessageSearch';
import './OysterunMessageSearch.css';

type SearchHitEvent = {
  event_id: string;
  room_id?: string;
  type: string;
  sender: string;
  origin_server_ts: number;
  content: Record<string, unknown>;
  unsigned?: Record<string, unknown>;
};

type SearchHit = {
  stream_seq: number;
  sub: number;
  category: string | null;
  event: SearchHitEvent;
  sender_display_name?: string | null;
};

export type SearchGroup = {
  session_id: string;
  session_name: string;
  agent_folder: string | null;
  provider: string | null;
  running: boolean;
  state: 'running' | 'stopped';
  stopped_at_ms?: number | null;
  last_active_at_ms?: number | null;
  resumable_history: boolean;
  hit_count: number;
  hits: SearchHit[];
  remaining?: number;
  next_cursor: string | null;
  search_index?: { state: 'building' | 'ready' | 'unavailable'; indexed: boolean };
};

type AllSessionsPage = {
  groups: SearchGroup[];
  folders: { folder: string | null; session_count: number }[];
  total_groups: number;
  next_group_offset: number | null;
  search_index?: { state: 'building' | 'ready' | 'unavailable'; indexed: boolean };
};

function searchQueryString(input: Record<string, string | number | null | undefined>): string {
  const params = new URLSearchParams();
  Object.entries(input).forEach(([key, value]) => {
    if (value !== null && value !== undefined && value !== '') params.set(key, String(value));
  });
  return params.toString();
}

const SEARCH_CLIENT_KEY = 'oysterun.message-search.client.v1';
const SEARCH_FAILURE_NOTICE_KEY = 'message-search:failure';
const SEARCH_INDEX_STATUS_POLL_MS = 10_000;
function searchClientId(): string {
  const stored = window.localStorage.getItem(SEARCH_CLIENT_KEY);
  if (stored) return stored;
  const created = createConnectivityRandomId();
  window.localStorage.setItem(SEARCH_CLIENT_KEY, created);
  return created;
}
// A job the Host stopped because a newer search of this client replaced it is final:
// a retry would start a new job that stops the other tab's job in turn (Owner walk
// 2026-11-04 S6, six extra start-and-replace jobs over ~25 s). Other errors keep the
// React Query default of three retries.
const retrySearch = (failureCount: number, error: Error) =>
  !isExpectedBackgroundSearchStop(error) && failureCount < 3;

const fetchSearch = async <T,>(
  query: Record<string, string | number | null | undefined>,
  querySignal?: AbortSignal,
  onBackground?: (active: boolean) => void
): Promise<T> => {
  const clientId = searchClientId();
  const headers = { 'X-Oysterun-Search-Client': clientId };
  const initial = await requestOysterunSessionSurface<T | BackgroundSearchJob<T>>(
    `/sessions/messages/search?${searchQueryString(query)}`,
    {
      method: 'GET',
      signal: querySignal,
      headers,
    }
  );
  return collectBackgroundSearch({
    initial,
    signal: querySignal,
    onBackground,
    read: (jobId, signal) =>
      requestOysterunSessionSurface<BackgroundSearchJob<T>>(
        `/sessions/messages/search-jobs/${encodeURIComponent(jobId)}`,
        { method: 'GET', signal, headers }
      ),
    cancel: (jobId) => {
      requestOysterunSessionSurface(`/sessions/messages/search-jobs/${encodeURIComponent(jobId)}`, {
        method: 'DELETE',
        headers,
      }).catch(() => undefined);
    },
  });
};

let renderOnlyClient: MatrixClient | undefined;
// Without a mounted Chat (opened from the Sessions page) the message renderer
// gets a signed-out client for this origin. It makes no requests; media of
// other Sessions is never loaded automatically.
function getRenderOnlyClient(): MatrixClient {
  renderOnlyClient ??= createClient({ baseUrl: window.location.origin });
  return renderOnlyClient;
}

type FilterButtonProps = {
  label: string;
  value: string;
  options: readonly (readonly [string, string])[];
  onChange: (value: string) => void;
  disabled?: boolean;
  testId: string;
};

function FilterButton({ label, value, options, onChange, disabled, testId }: FilterButtonProps) {
  const [anchor, setAnchor] = useState<RectCords>();
  const changed = value !== options[0][0];
  const choose = (next: string) => {
    setAnchor(undefined);
    onChange(next);
  };
  return (
    <PopOut
      anchor={anchor}
      align="Start"
      position="Bottom"
      content={
        <FocusTrap
          focusTrapOptions={{
            initialFocus: false,
            onDeactivate: () => setAnchor(undefined),
            clickOutsideDeactivates: true,
            escapeDeactivates: stopPropagation,
          }}
        >
          <Menu variant="Surface">
            <Header size="300" variant="Surface" style={{ padding: `0 ${config.space.S300}` }}>
              <Text size="L400">{label}</Text>
            </Header>
            <Line variant="Surface" size="300" />
            <div style={{ padding: config.space.S100 }}>
              {options.map(([key, text]) => (
                <MenuItem
                  key={key || 'all'}
                  onClick={() => choose(key)}
                  variant="Surface"
                  size="300"
                  radii="300"
                  aria-pressed={value === key}
                >
                  <Text size="T300">{text}</Text>
                </MenuItem>
              ))}
            </div>
          </Menu>
        </FocusTrap>
      }
    >
      <Chip
        variant={changed ? 'Success' : 'SurfaceVariant'}
        radii="Pill"
        disabled={disabled}
        aria-disabled={disabled}
        after={<OysterunChevron variant="dropdown" size={14} expanded={Boolean(anchor)} />}
        onClick={(event: React.MouseEvent<HTMLButtonElement>) =>
          setAnchor(event.currentTarget.getBoundingClientRect())
        }
        data-oysterun-search-filter={testId}
      >
        <Text size="T200">{optionLabel(options, value)}</Text>
      </Chip>
    </PopOut>
  );
}

type HostSearchResultGroupProps = {
  group: SearchGroup;
  showHeader: boolean;
  highlights: string[];
  hour24Clock: boolean;
  dateFormatString: string;
  onOpen: (group: SearchGroup, eventId: string) => void;
  footer?: React.ReactNode;
};

export function HostSearchResultGroup({
  group,
  showHeader,
  highlights,
  hour24Clock,
  dateFormatString,
  onOpen,
  footer,
}: HostSearchResultGroupProps) {
  const mx = useOptionalMatrixClient() ?? getRenderOnlyClient();
  // P613/P614: links in a result open like the same links in Chat and Pinned Messages,
  // in the desktop browser and in the App.
  const oysterunInlineLinkHandlers = useOysterunInlineLinkHandlers();
  const highlightRegex = useMemo(() => makeHighlightRegex(highlights), [highlights]);
  const linkifyOpts = useMemo<LinkifyOpts>(() => ({ ...LINKIFY_OPTS }), []);
  const roomId = group.hits[0]?.event.room_id ?? '';
  const htmlReactParserOptions = useMemo<HTMLReactParserOptions>(
    () =>
      getReactCustomHtmlParser(mx, roomId, {
        linkifyOpts,
        highlightRegex,
        useAuthentication: false,
      }),
    [mx, roomId, linkifyOpts, highlightRegex]
  );
  const renderEvent = useMatrixEventRenderer<[SearchHitEvent, string, GetContentCallback]>(
    {
      [MessageEvent.RoomMessage]: (event, displayName, getContent) => {
        if (
          (event.unsigned as { redacted_because?: { content: { reason?: string } } })
            ?.redacted_because
        ) {
          return <RedactedContent />;
        }
        return (
          <RenderMessageContent
            displayName={displayName}
            msgType={String(event.content.msgtype ?? '')}
            ts={event.origin_server_ts}
            getContent={getContent}
            mediaAutoLoad={false}
            urlPreview={false}
            htmlReactParserOptions={htmlReactParserOptions}
            linkifyOpts={linkifyOpts}
            highlightRegex={highlightRegex}
            outlineAttachment
          />
        );
      },
    },
    undefined,
    (event) => (
      <Box grow="Yes" direction="Column">
        <Text size="T400" priority="300">
          <code className={customHtmlCss.Code}>{event.type}</code>
          {' event'}
        </Text>
      </Box>
    )
  );
  const handleOpen: MouseEventHandler<HTMLElement> = (event) => {
    const eventId = event.currentTarget.getAttribute('data-event-id');
    if (eventId) onOpen(group, eventId);
  };
  const avatar = getProviderAvatar(group.provider, group.session_name);
  const label = stoppedLabel(group);
  return (
    <MatrixClientProvider value={mx}>
      <Box
        direction="Column"
        gap="200"
        data-oysterun-search-group={group.session_id}
        data-oysterun-search-group-state={group.state}
        onClick={oysterunInlineLinkHandlers.onClick}
        onKeyDown={oysterunInlineLinkHandlers.onKeyDown}
      >
        {showHeader && (
          <Header size="300" data-oysterun-search-group-header="true">
            <Box gap="200" grow="Yes" alignItems="Center" data-oysterun-search-group-heading="true">
              <Avatar size="200" radii="Pill">
                <img
                  src={avatar.src}
                  alt={avatar.label}
                  style={{
                    width: '100%',
                    height: '100%',
                    background: avatar.background || undefined,
                  }}
                />
              </Avatar>
              <Text size="H4" truncate data-oysterun-search-group-name="true">
                {group.session_name}
              </Text>
              <Text size="T400" priority="300" truncate data-oysterun-search-group-folder="true">
                {`· ${folderLabel(group.agent_folder)}`}
              </Text>
              {label && (
                <Text
                  size="L400"
                  className={ContainerColor({ variant: 'Primary' })}
                  style={{
                    padding: `${toRem(2)} ${config.space.S200}`,
                    borderRadius: config.radii.R300,
                  }}
                  data-oysterun-search-group-stopped-label="true"
                >
                  {label}
                </Text>
              )}
            </Box>
          </Header>
        )}
        <Box direction="Column" gap="100">
          {group.hits.map((hit) => {
            const { event } = hit;
            const displayName =
              hit.sender_display_name || getMxIdLocalPart(event.sender) || event.sender;
            const getContent = (() => event.content) as GetContentCallback;
            return (
              <SequenceCard
                key={`${event.event_id}.${hit.sub}`}
                style={{ padding: config.space.S400 }}
                variant="SurfaceVariant"
                direction="Column"
                data-oysterun-search-hit={`${event.event_id}.${hit.sub}`}
              >
                <ModernLayout
                  before={
                    <AvatarBase>
                      <Avatar size="300">
                        <UserAvatar
                          userId={event.sender}
                          alt={displayName}
                          renderFallback={() => <Icon size="200" src={Icons.User} filled />}
                        />
                      </Avatar>
                    </AvatarBase>
                  }
                >
                  <Box gap="300" justifyContent="SpaceBetween" alignItems="Center" grow="Yes">
                    <Box gap="200" alignItems="Baseline">
                      <Username style={{ color: colorMXID(event.sender) }}>
                        <Text as="span" truncate>
                          <UsernameBold>{displayName}</UsernameBold>
                        </Text>
                      </Username>
                      <Time
                        ts={event.origin_server_ts}
                        hour24Clock={hour24Clock}
                        dateFormatString={dateFormatString}
                      />
                    </Box>
                    <Box shrink="No" gap="200" alignItems="Center">
                      <Chip
                        data-event-id={event.event_id}
                        onClick={handleOpen}
                        variant="Secondary"
                        radii="400"
                      >
                        <Text size="T200">Open</Text>
                      </Chip>
                    </Box>
                  </Box>
                  {renderEvent(event.type, false, event, displayName, getContent)}
                </ModernLayout>
              </SequenceCard>
            );
          })}
          {footer}
        </Box>
      </Box>
    </MatrixClientProvider>
  );
}

type RemainingProps = {
  group: SearchGroup;
  query: Record<string, string | number | null | undefined>;
  pages: number;
  onPagesChange: (pages: number) => void;
  render: (group: SearchGroup, footer: React.ReactNode) => React.ReactNode;
  onBackground: (key: string, active: boolean) => void;
};

/** All Sessions group: the preview hits, then "Show the remaining N" pages of 20 in place. */
let lastPresentedSearchFailureMessage = '';

function notifySearchFailure(error: unknown): void {
  const message = oysterunHostActionErrorText("Couldn't search messages right now", error, {
    isUpload: false,
  });
  if (message === OYSTERUN_TRAFFIC_LIMIT_MESSAGE) {
    showOysterunShellNotice(message, { error: true });
    return;
  }
  if (lastPresentedSearchFailureMessage && lastPresentedSearchFailureMessage !== message) {
    resolveOysterunShellNotice(SEARCH_FAILURE_NOTICE_KEY);
  }
  lastPresentedSearchFailureMessage = message;
  showOysterunShellNotice(message, {
    error: true,
    dedupeKey: SEARCH_FAILURE_NOTICE_KEY,
  });
}

function AllSessionsGroup({
  group,
  query,
  pages,
  onPagesChange,
  render,
  onBackground,
}: RemainingProps) {
  const { data, error, isError, fetchStatus, fetchNextPage, refetch, hasNextPage, isFetching } = useInfiniteQuery({
    enabled: pages > 0 && Boolean(group.next_cursor),
    refetchOnWindowFocus: false,
    retry: retrySearch,
    // The group's own cursor and count: a refetched group never reuses pages of an older result.
    queryKey: [
      'oysterun-search-remaining',
      group.session_id,
      group.next_cursor,
      group.hit_count,
      query,
    ],
    queryFn: ({ pageParam, signal }) => {
      const key = `remaining:${group.session_id}:${pageParam}`;
      return fetchSearch<{ group: SearchGroup }>(
        {
          ...query,
          scope: 'all',
          session_id: group.session_id,
          cursor: pageParam,
        },
        signal,
        (active) => onBackground(key, active)
      ).then((body) => body.group);
    },
    initialPageParam: group.next_cursor as string,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const loadedPages = data?.pages.length ?? 0;
  useEffect(() => {
    if (pages > loadedPages && hasNextPage && !isFetching && !isError && fetchStatus === 'idle') {
      void fetchNextPage();
    }
  }, [pages, loadedPages, hasNextPage, isFetching, isError, fetchStatus, fetchNextPage]);
  useEffect(() => {
    if (error && !isExpectedBackgroundSearchStop(error)) {
      console.warn('[oysterun-search] group remaining search failed', error);
      notifySearchFailure(error);
    }
  }, [error]);
  const extra = data?.pages.flatMap((page) => page.hits) ?? [];
  const shown = group.hits.length + extra.length;
  const remaining = Math.max(0, group.hit_count - shown);
  const canLoadMoreInGroup =
    remaining > 0 && Boolean(group.next_cursor) && (loadedPages === 0 || hasNextPage || isError);
  const footer =
    canLoadMoreInGroup ? (
      <SequenceCard
        as="button"
        type="button"
        variant="SurfaceVariant"
        style={{
          padding: `${config.space.S300} ${config.space.S400}`,
          cursor: 'pointer',
          textAlign: 'left',
        }}
        direction="Row"
        gap="200"
        alignItems="Center"
        disabled={isFetching}
        onClick={() => {
          if (isFetching) return;
          if (pages <= loadedPages && !isError) {
            onPagesChange(loadedPages + 1);
            return;
          }
          if (loadedPages === 0) {
            void refetch();
          } else if (hasNextPage) {
            void fetchNextPage();
          } else {
            void refetch();
          }
        }}
        data-oysterun-search-show-remaining={group.session_id}
      >
        {isFetching ? (
          <Spinner size="100" variant="Secondary" />
        ) : (
          <OysterunChevron variant="inline" size={14} />
        )}
        <Text size="T300" style={{ fontWeight: 700 }}>
          {`Show the remaining ${remaining} in this Session`}
        </Text>
      </SequenceCard>
    ) : null;
  return <>{render({ ...group, hits: [...group.hits, ...extra] }, footer)}</>;
}

function useLoadMoreSentinel(enabled: boolean, onVisible: () => void): RefObject<HTMLDivElement> {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (!enabled || !node) return undefined;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) onVisible();
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [enabled, onVisible]);
  return ref;
}

type OysterunMessageSearchProps = {
  onOpenResult: (group: SearchGroup, eventId: string) => void;
};

export function OysterunMessageSearch({ onOpenResult }: OysterunMessageSearchProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [hour24Clock] = useSetting(settingsAtom, 'hour24Clock');
  const [dateFormatString] = useSetting(settingsAtom, 'dateFormatString');
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [backgroundSearchKey, setBackgroundSearchKey] = useState<string | null>(null);
  const reportBackgroundSearch = useCallback((key: string, isActive: boolean) => {
    setBackgroundSearchKey((current) => {
      if (isActive) return key;
      if (current === key) return null;
      return current;
    });
  }, []);

  const term = searchParams.get('term') || '';
  const sessionId = searchParams.get('session_id') || '';
  // Owner Q11 A: from the Sessions page or Switch Session panel magnifier
  // only All Sessions is offered.
  const allOnly = searchParams.get('entry') === 'all' || !sessionId;
  const scope: OysterunMessageSearchScope =
    !allOnly && searchParams.get('scope') === 'session' ? 'session' : 'all';
  const folder = searchParams.get('folder') || '';
  const provider = searchParams.get('provider') || '';
  const date = searchParams.get('date') || '';
  const sender = searchParams.get('sender') || '';
  const expanded = useMemo(() => parseExpanded(searchParams.get('expanded')), [searchParams]);
  const indexStatus = useQuery({
    queryKey: ['oysterun-message-search-index-status'],
    queryFn: ({ signal }) =>
      requestOysterunSessionSurface<{ state: 'building' | 'ready' | 'unavailable' }>(
        '/sessions/messages/search-index-status',
        { method: 'GET', signal }
      ),
    refetchInterval: (query) =>
      query.state.data?.state === 'building' ? SEARCH_INDEX_STATUS_POLL_MS : false,
  });
  const indexWasBuilding = useRef(false);

  const update = (mutate: (params: URLSearchParams) => void, replace = false) =>
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        mutate(next);
        return next;
      },
      { replace }
    );
  // Searching or changing a filter starts the groups over (no expansions).
  const updateSearch = (mutate: (params: URLSearchParams) => void) =>
    update((params) => {
      mutate(params);
      params.delete('expanded');
    });

  useEffect(() => {
    if (searchInputRef.current) searchInputRef.current.value = term;
  }, [term]);

  const sinceMs = useMemo(() => searchSinceMs(date), [date]);
  const allQuery = { q: term, folder, provider, since_ms: sinceMs, sender };
  const allBackgroundKey = `all:${searchQueryString(allQuery)}`;
  const allSearch = useInfiniteQuery({
    enabled: Boolean(term) && scope === 'all',
    // Owner walk 2026-11-04 (S6 Round 3): two tabs of one browser share one search
    // client; a refetch on tab focus started a new job and stopped the other tab's.
    refetchOnWindowFocus: false,
    retry: retrySearch,
    queryKey: ['oysterun-search-all', term, folder, provider, date, sender],
    queryFn: ({ pageParam, signal }) => {
      const key = `${allBackgroundKey}:${pageParam || 0}`;
      return fetchSearch<AllSessionsPage>(
        { ...allQuery, group_offset: pageParam || undefined },
        signal,
        (isActive) => reportBackgroundSearch(key, isActive)
      );
    },
    initialPageParam: 0,
    getNextPageParam: (last) => last.next_group_offset ?? undefined,
  });
  const sessionQuery = { q: term, since_ms: sinceMs, sender };
  const sessionBackgroundKey = `session:${sessionId}:${searchQueryString(sessionQuery)}`;
  const sessionSearch = useInfiniteQuery({
    enabled: Boolean(term) && scope === 'session',
    refetchOnWindowFocus: false,
    retry: retrySearch,
    queryKey: ['oysterun-search-session', sessionId, term, date, sender],
    queryFn: ({ pageParam, signal }) => {
      const key = `${sessionBackgroundKey}:${pageParam || ''}`;
      return fetchSearch<{ group: SearchGroup }>(
        {
          ...sessionQuery,
          scope: 'session',
          session_id: sessionId,
          cursor: pageParam || undefined,
        },
        signal,
        (isActive) => reportBackgroundSearch(key, isActive)
      ).then((body: { group: SearchGroup; search_index?: SearchGroup['search_index'] }) => ({
        ...body.group,
        search_index: body.search_index,
      }));
    },
    initialPageParam: '',
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const active = scope === 'all' ? allSearch : sessionSearch;
  useEffect(() => {
    if (active.error && !isExpectedBackgroundSearchStop(active.error)) {
      console.warn('[oysterun-search] search failed', active.error);
      notifySearchFailure(active.error);
    }
  }, [active.error]);
  useEffect(() => {
    if (indexStatus.data?.state === 'building') {
      indexWasBuilding.current = true;
      return;
    }
    if (indexStatus.data?.state === 'ready' && indexWasBuilding.current) {
      indexWasBuilding.current = false;
      resolveOysterunShellNotice(SEARCH_FAILURE_NOTICE_KEY);
    }
  }, [indexStatus.data?.state]);
  const loadMore = useCallback(() => {
    if (
      active.hasNextPage &&
      !active.isFetchingNextPage &&
      !active.isFetching &&
      !active.isError &&
      active.fetchStatus === 'idle'
    ) {
      void active.fetchNextPage();
    }
  }, [active]);
  const sentinelRef = useLoadMoreSentinel(
    Boolean(active.hasNextPage && !active.isError),
    loadMore
  );

  const groups = scope === 'all' ? allSearch.data?.pages.flatMap((page) => page.groups) ?? [] : [];
  const folders = allSearch.data?.pages[0]?.folders ?? [];
  const sessionHits = sessionSearch.data?.pages.flatMap((page) => page.hits) ?? [];
  const sessionGroup = sessionSearch.data?.pages[0]
    ? { ...sessionSearch.data.pages[0], hits: sessionHits }
    : null;
  const currentSessionName =
    getOysterunSessionDataSnapshot().session_rows.find((row) => row.session_id === sessionId)
      ?.session_name ||
    sessionGroup?.session_name ||
    'This Session';

  const folderOptions: [string, string][] = [
    ['', 'All folders'],
    ...folders
      .filter((entry) => entry.folder)
      .map(
        (entry) =>
          [entry.folder as string, `${folderLabel(entry.folder)} (${entry.session_count})`] as [
            string,
            string
          ]
      ),
  ];
  if (folder && !folderOptions.some(([key]) => key === folder)) {
    // Owner Q11 A: a chosen folder without results stays chosen.
    folderOptions.push([folder, `${folderLabel(folder)} (0)`]);
  }
  const appliedFilters = [
    scope === 'all' && folder ? `folder ${folderLabel(folder)}` : null,
    scope === 'all' && provider ? optionLabel(SEARCH_PROVIDER_OPTIONS, provider) : null,
    date ? optionLabel(SEARCH_DATE_OPTIONS, date) : null,
    sender ? optionLabel(SEARCH_SENDER_OPTIONS, sender) : null,
  ].filter(Boolean);
  const noResults =
    Boolean(term) &&
    active.status === 'success' &&
    (scope === 'all' ? groups.length === 0 : sessionHits.length === 0);
  const highlights = term ? [term] : [];
  const where = scope === 'all' ? 'all Sessions' : currentSessionName;

  return (
    <Box direction="Column" gap="700" data-oysterun-message-search-scope={scope}>
      <Box direction="Column" gap="300">
        <SearchInput
          active={Boolean(term)}
          loading={Boolean(term) && active.status === 'pending'}
          searchInputRef={searchInputRef}
          onSearch={(value) => {
            if (value === term && active.isError && !active.isFetching) {
              void active.refetch();
              return;
            }
            // P832 Owner Decision 4: count only active non-empty 9-grid cross-session searches
            // (exclude single-session search, filters, pagination, polling, background jobs, retries).
            if (scope === 'all' && value.trim().length > 0) {
              void recordOysterunHostTelemetryFeature('full_text_search');
            }
            updateSearch((params) => params.set('term', value));
          }}
          onReset={() => {
            if (searchInputRef.current) searchInputRef.current.value = '';
            updateSearch((params) => params.delete('term'));
          }}
        />
        {indexStatus.data?.state === 'building' && (
          <Box alignItems="Center" gap="100" data-oysterun-search-index-building="true">
            <Spinner variant="Secondary" size="200" />
            <Text size="T200">
              Search index is being built. Searches may be slower until it is ready.
            </Text>
          </Box>
        )}
        {backgroundSearchKey && (
          <Box alignItems="Center" gap="100" data-oysterun-background-search="true">
            <Spinner variant="Secondary" size="200" />
            <Text size="T200">Searching… this can take a few minutes on a large history</Text>
          </Box>
        )}
        <Box direction="Column" gap="100">
          <Text size="L400">Filter</Text>
          <Box gap="200" wrap="Wrap" alignItems="Center">
            {!allOnly && (
              <Chip
                variant={scope === 'session' ? 'Success' : 'Surface'}
                aria-pressed={scope === 'session'}
                before={scope === 'session' && <Icon size="100" src={Icons.Check} />}
                outlined
                onClick={() => updateSearch((params) => params.set('scope', 'session'))}
                data-oysterun-search-scope="session"
              >
                <Text size="T200">{currentSessionName}</Text>
              </Chip>
            )}
            <Chip
              variant={scope === 'all' ? 'Success' : 'Surface'}
              aria-pressed={scope === 'all'}
              before={scope === 'all' && <Icon size="100" src={Icons.Check} />}
              outlined
              onClick={() => updateSearch((params) => params.set('scope', 'all'))}
              data-oysterun-search-scope="all"
            >
              <Text size="T200">All Sessions</Text>
            </Chip>
          </Box>
          <Box gap="200" wrap="Wrap">
            {scope === 'all' && (
              <>
                <FilterButton
                  label="Folder"
                  value={folder}
                  options={folderOptions}
                  disabled={!term}
                  testId="folder"
                  onChange={(next) =>
                    updateSearch((params) =>
                      next ? params.set('folder', next) : params.delete('folder')
                    )
                  }
                />
                <FilterButton
                  label="Provider"
                  value={provider}
                  options={SEARCH_PROVIDER_OPTIONS}
                  testId="provider"
                  onChange={(next) =>
                    updateSearch((params) =>
                      next ? params.set('provider', next) : params.delete('provider')
                    )
                  }
                />
              </>
            )}
            <FilterButton
              label="Date"
              value={date}
              options={SEARCH_DATE_OPTIONS}
              testId="date"
              onChange={(next) =>
                updateSearch((params) => (next ? params.set('date', next) : params.delete('date')))
              }
            />
            <FilterButton
              label="Sender"
              value={sender}
              options={SEARCH_SENDER_OPTIONS}
              testId="sender"
              onChange={(next) =>
                updateSearch((params) =>
                  next ? params.set('sender', next) : params.delete('sender')
                )
              }
            />
          </Box>
        </Box>
      </Box>

      {!term && (
        <OysterunEmptyState title={scope === 'all' ? 'Search all Sessions' : 'Search Messages'}>{
                scope === 'all'
                  ? 'Search messages, tool calls and file names in every running and stopped Session on this Host.'
                  : 'Search messages, tool calls and file names in this Session.'
              }</OysterunEmptyState>
      )}

      {noResults && (
        <Box
          className={ContainerColor({ variant: 'Warning' })}
          style={{ padding: config.space.S300, borderRadius: config.radii.R400 }}
          alignItems="Center"
          gap="200"
          data-oysterun-search-no-results="true"
        >
          <Icon size="200" src={Icons.Info} />
          <Text>
            No results found for <b>{`"${term}"`}</b>
            {` in ${where}`}
            {appliedFilters.length > 0 ? ` with ${appliedFilters.join(', ')}` : ''}
          </Text>
        </Box>
      )}

      {term && active.status === 'pending' && (
        <Box direction="Column" gap="100">
          {[...Array(6).keys()].map((key) => (
            <SequenceCard variant="SurfaceVariant" key={key} style={{ minHeight: toRem(80) }} />
          ))}
        </Box>
      )}

      {term && (groups.length > 0 || sessionHits.length > 0) && (
        <Box direction="Column" gap="500">
          <Box direction="Column" gap="200">
            <Text size="H5">{`Results for "${term}"${
              scope === 'all' ? ' in all Sessions' : ''
            }`}</Text>
            <Line size="300" variant="Surface" />
          </Box>
          {scope === 'all' &&
            groups.map((group) => (
              <AllSessionsGroup
                key={group.session_id}
                group={group}
                query={allQuery}
                pages={expanded.get(group.session_id) ?? 0}
                onPagesChange={(pages) =>
                  update((params) => {
                    const next = new Map(expanded);
                    next.set(group.session_id, pages);
                    params.set('expanded', formatExpanded(next));
                  }, true)
                }
                onBackground={reportBackgroundSearch}
                render={(shownGroup, footer) => (
                  <HostSearchResultGroup
                    group={shownGroup}
                    showHeader
                    highlights={highlights}
                    hour24Clock={hour24Clock}
                    dateFormatString={dateFormatString}
                    onOpen={onOpenResult}
                    footer={footer}
                  />
                )}
              />
            ))}
          {scope === 'session' && sessionGroup && (
            <HostSearchResultGroup
              group={sessionGroup}
              showHeader={false}
              highlights={highlights}
              hour24Clock={hour24Clock}
              dateFormatString={dateFormatString}
              onOpen={onOpenResult}
            />
          )}
          <div ref={sentinelRef} />
          {active.hasNextPage && active.isError && !active.isFetchingNextPage && (
            <SequenceCard
              as="button"
              type="button"
              variant="SurfaceVariant"
              style={{
                padding: `${config.space.S300} ${config.space.S400}`,
                cursor: 'pointer',
                textAlign: 'left',
              }}
              direction="Row"
              gap="200"
              alignItems="Center"
              onClick={() => void active.fetchNextPage()}
              data-oysterun-search-load-more-retry="true"
            >
              <OysterunChevron variant="inline" size={14} />
              <Text size="T300" style={{ fontWeight: 700 }}>
                Retry loading more results
              </Text>
            </SequenceCard>
          )}
          {active.isFetchingNextPage && (
            <Box justifyContent="Center" alignItems="Center">
              <Spinner size="600" variant="Secondary" />
            </Box>
          )}
        </Box>
      )}
    </Box>
  );
}

export function useOysterunMessageSearchOpen(): (group: SearchGroup, eventId: string) => void {
  const navigate = useNavigate();
  return useCallback(
    (group: SearchGroup, eventId: string) => {
      // A running Session switches in place (ClientRoot owns the transition
      // and keeps focus_event_id); a stopped one opens its read-only Chat.
      navigate(
        `/app/sessions/${encodeURIComponent(
          group.session_id
        )}/chat?focus_event_id=${encodeURIComponent(eventId)}`
      );
    },
    [navigate]
  );
}
