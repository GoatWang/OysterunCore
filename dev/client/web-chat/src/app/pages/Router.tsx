import '../../oysterun/surfaces/standalone/OriginalStandalone.css';
import React, { useCallback, useEffect, useState } from 'react';
import {
  Navigate,
  Outlet,
  Route,
  createBrowserRouter,
  createHashRouter,
  createRoutesFromElements,
  redirect,
  useLocation,
  useNavigate,
  useParams,
} from 'react-router-dom';

import { buildLegacySessionAliasTarget } from '../../../../session-data/legacy-session-aliases.mjs';

import { ClientConfig } from '../hooks/useClientConfig';
import { AuthLayout, Login, Register, ResetPassword } from './auth';
import {
  DIRECT_PATH,
  EXPLORE_PATH,
  HOME_PATH,
  LOGIN_PATH,
  INBOX_PATH,
  REGISTER_PATH,
  RESET_PASSWORD_PATH,
  SPACE_PATH,
  _CREATE_PATH,
  _FEATURED_PATH,
  _INVITES_PATH,
  _JOIN_PATH,
  _LOBBY_PATH,
  _NOTIFICATIONS_PATH,
  _ROOM_PATH,
  _SEARCH_PATH,
  _SERVER_PATH,
  CREATE_PATH,
} from './paths';
import {
  getExploreFeaturedPath,
  getHomePath,
  getInboxNotificationsPath,
  getSpaceLobbyPath,
} from './pathUtils';
import { ClientBindAtoms, ClientLayout, ClientRoot } from './client';
import { Home, HomeRouteRoomProvider, HomeSearch } from './client/home';
import { Direct, DirectCreate, DirectRouteRoomProvider } from './client/direct';
import { RouteSpaceProvider, Space, SpaceRouteRoomProvider, SpaceSearch } from './client/space';
import { Explore, FeaturedRooms, PublicRooms } from './client/explore';
import { Notifications, Inbox, Invites } from './client/inbox';
import { Room } from '../features/room';
import { Lobby } from '../features/lobby';
import { WelcomePage } from './client/WelcomePage';
import { SidebarNav } from './client/SidebarNav';
import { PageRoot } from '../components/page';
import { ScreenSize, useScreenSizeContext } from '../hooks/useScreenSize';
import { MobileFriendlyPageNav, MobileFriendlyClientNav } from './MobileFriendly';
import { ClientInitStorageAtom } from './client/ClientInitStorageAtom';
import { ClientNonUIFeatures } from './client/ClientNonUIFeatures';
import {
  AuthRouteThemeManager,
  OysterunSessionlessThemeManager,
  UnAuthRouteThemeManager,
} from './ThemeManager';
import { ReceiveSelfDeviceVerification } from '../components/DeviceVerification';
import { AutoRestoreBackupOnVerification } from '../components/BackupRestore';
import { RoomSettingsRenderer } from '../features/room-settings';
import { ClientRoomsNotificationPreferences } from './client/ClientRoomsNotificationPreferences';
import { SpaceSettingsRenderer } from '../features/space-settings';
import { UserRoomProfileRenderer } from '../components/UserRoomProfileRenderer';
import { CreateRoomModalRenderer } from '../features/create-room';
import { HomeCreateRoom } from './client/home/CreateRoom';
import { Create } from './client/create';
import { CreateSpaceModalRenderer } from '../features/create-space';
import { SearchModalRenderer } from '../features/search';
import { CallStatusRenderer } from './CallStatusRenderer';
import { resolveRouterDocumentBase, type RouterDocumentBase } from './routerDocumentBase';
import { isOysterunMessageSearchPath } from '../../oysterun/messageSearchPaths';
import { OysterunMessageSearchPage } from '../../oysterun/surfaces/search/OysterunMessageSearchPage';
import { CallEmbedProvider } from '../components/CallEmbedProvider';
import {
  getOysterunHostSessionChatPathForSession,
  getOysterunSessionDataSnapshot,
  subscribeOysterunSessionData,
  type OysterunSessionDataView,
  getOysterunHostSessionRouteSearch,
  getOysterunHostSessionIdFromPathname,
  getOysterunRouteCRoomEntryBindingProof,
  hasOysterunHostSessionRoute,
  isOysterunCleanSessionAppPath,
} from '../../oysterun/OysterunHostClient';
import {
  isOysterunRetainedChatBrowser,
  OysterunChatVisitEpochContext,
  OysterunChatVisibleContext,
  readOysterunChatVisitEpoch,
} from '../../oysterun/OysterunChatVisitEpoch';
import { OysterunRecoveryPage } from '../../oysterun/OysterunRecoveryPage';
import { LoopSurface } from '../../oysterun/surfaces/loop/LoopSurface';
import { ExplorerSurface } from '../../oysterun/surfaces/explorer/ExplorerSurface';
import {
  FolderPickerSurface,
  StandaloneExplorerSurface,
} from '../../oysterun/surfaces/explorer/StandaloneBrowseSurfaces';
import {
  ChangePasswordSurface,
  ToolDetailSurface,
} from '../../oysterun/surfaces/utilities/StandaloneUtilitySurfaces';
import { ProfileSurface } from '../../oysterun/surfaces/profile/ProfileSurface';
import { PreviewSurfaceRoute } from '../../oysterun/surfaces/preview/PreviewSurfaceRoute';
import '../../oysterun/surfaces/mail/MailSurface.css';
import { MailSurface } from '../../oysterun/surfaces/mail/MailSurface';
import { WebsiteSurface } from '../../oysterun/surfaces/standalone/WebsiteSurface';
import { BrowserSurface } from '../../oysterun/surfaces/standalone/BrowserSurface';
import { useMatrixClient } from '../hooks/useMatrixClient';
import { IsDirectRoomProvider, RoomProvider } from '../hooks/useRoom';
import { SessionsSurface } from '../../oysterun/surfaces/sessions/SessionsSurface';
import { SessionSetupSurface } from '../../oysterun/surfaces/sessions/SessionSetupSurface';
import { FolderSessionsSurface } from '../../oysterun/surfaces/sessions/FolderSessionsSurface';
import { SchedulerSurface } from '../../oysterun/surfaces/scheduler/SchedulerSurface';
import { OysterunSetupSurface } from '../../oysterun/surfaces/setup/OysterunSetupSurface';
import { HostPreferencesSurface } from '../../oysterun/surfaces/settings/HostPreferencesSurface';
import { VoiceInputUsageSurface } from '../../oysterun/surfaces/settings/VoiceInputUsageSurface';
import { UsageSurface } from '../../oysterun/surfaces/usage/UsageSurface';
import { OysterunHostPageNotifications } from '../../oysterun/OysterunHostPageNotifications';
import { OysterunEntryNoticeProvider } from '../../oysterun/OysterunEntryNotices';
import { OysterunAutomaticUpdateCheck } from '../../oysterun/OysterunUpdateReminder';
import { setOysterunLifecycleResultNavigate } from '../../oysterun/OysterunLifecycleResult';
import { setOysterunAppNavigate } from '../../oysterun/OysterunInAppNavigation';
import { noteOysterunRouterLocation } from '../../oysterun/OysterunInAppNavigation';
import { OysterunUnreadFavicon } from '../../oysterun/OysterunUnreadFavicon';
import { OysterunSessionShellProvider } from '../../oysterun/OysterunSessionSwitcher';
import { readOysterunLastChat } from '../../oysterun/OysterunEntryDestination';
import { lazyWithChunkReload } from '../../oysterun/lazyWithChunkReload';
import { OysterunRouteErrorScreen } from '../../oysterun/OysterunRouteErrorScreen';
import { OysterunNavigationBlockerHost } from '../../oysterun/OysterunNavigationBlocker';

// xterm.js is loaded only by the Terminal page. P619: a page left open across a Host
// update reloads once when that file is gone.
const TerminalSurface = lazyWithChunkReload(
  () => import('../../oysterun/surfaces/terminal/TerminalSurface')
);

const getHomePathWithOysterunHostSessionRoute = (): string | undefined => {
  const routeSearch = getOysterunHostSessionRouteSearch();
  return routeSearch ? `${getHomePath()}${routeSearch}` : undefined;
};

const OYSTERUN_NO_SESSION_PATH = '/oysterun-no-session/';
const OYSTERUN_CLEAN_SESSION_WORKSPACE_PATH = '/app/sessions/:sessionId';

const getOysterunNoSessionPath = (): string => OYSTERUN_NO_SESSION_PATH;

// The Chat client remounts this route when it switches Sessions (its subtree
// is keyed by the bound room). Remembering the mounted workspace for the
// document keeps a Host page full width during that remount instead of one
// narrow frame inside the Chat layout (R1027-OW12).
let oysterunChatWorkspaceMounted = false;

// A Host page inside the Chat client layout fills the whole workspace exactly as when
// it is opened directly (R1027-OW1).
const OYSTERUN_HOST_PAGE_CONTAINER_STYLE: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  flex: '1 1 auto',
  minWidth: 0,
  minHeight: 0,
};

// beta.32 opened the Chat client only as its own document at a Session route, so
// Cinny's own navigation (the Home room list, Inbox and Explore panels) never showed
// beside the Switch Session sidebar. One document now also starts on Host pages and
// enters Chat in place, and createRouter runs again on a phone/desktop resize; so once
// this document has started on a Host page, the no-Session page or a Session route,
// Cinny's navigation stays hidden for the document (R1027-OW19).
let oysterunRouteCChatShellDocument = false;
// P443: the router's history type and basename also belong to the document.
let oysterunDocumentRouterBase: RouterDocumentBase | undefined;

function OysterunCleanSessionWorkspaceRoute() {
  const mx = useMatrixClient();
  const location = useLocation();
  const cleanWorkspace = isOysterunCleanSessionAppPath(location.pathname);
  if (cleanWorkspace) oysterunChatWorkspaceMounted = true;
  // Once Chat has mounted, every product route keeps the same Matrix client,
  // Room and timeline alive. The active surface is rendered by this Outlet.
  const keepWorkspace =
    cleanWorkspace || (oysterunChatWorkspaceMounted && location.pathname.startsWith('/app/'));
  if (!keepWorkspace) {
    // R1027-OW22: leaving a document's first Chat before it finished loading reaches
    // a Host page here before the Chat ever rendered; it still fills the workspace.
    return location.pathname.startsWith('/app/') ? (
      <div data-oysterun-session-workspace-host-page="true" style={OYSTERUN_HOST_PAGE_CONTAINER_STYLE}>
        <Outlet />
      </div>
    ) : (
      <Outlet />
    );
  }
  const roomEntryBinding = getOysterunRouteCRoomEntryBindingProof();
  const matrixRoomId = roomEntryBinding.matrix_room_id;
  const room = matrixRoomId ? mx.getRoom(matrixRoomId) : undefined;
  const chatVisible = location.pathname.endsWith('/chat') || location.pathname.endsWith('/chat/');
  // P250 Chat visits (R1027-OW20): a Host page outside this Session ends the Chat
  // visit, as the separate beta.32 Host-page documents did.
  const chatVisitEpoch = readOysterunChatVisitEpoch({
    sessionPage: cleanWorkspace,
    chatVisible,
    retainedChatBrowser: isOysterunRetainedChatBrowser(
      location,
      roomEntryBinding.host_session_id || ''
    ),
  });

  if (!matrixRoomId || !room) {
    return (
      <OysterunRecoveryPage
        state="clean_chat_room_missing"
        title="Chat unavailable"
        message="Couldn't open this Session's chat right now."
        testId="oysterun-routec-clean-chat-unavailable"
        proofAttributes={{
          'data-oysterun-routec-clean-session-path': 'true',
          'data-oysterun-clean-session-path': 'true',
          'data-oysterun-clean-session-testid': 'oysterun-clean-session-clean-chat-unavailable',
          'data-oysterun-routec-room-entry-contract': roomEntryBinding.contract,
          'data-oysterun-clean-session-room-entry-contract': roomEntryBinding.contract,
          'data-oysterun-routec-room-entry-state': 'bound_room_missing_after_sync',
          'data-oysterun-clean-session-room-entry-state': 'bound_room_missing_after_sync',
          'data-oysterun-routec-room-entry-ready': 'false',
          'data-oysterun-clean-session-room-entry-ready': 'false',
          'data-oysterun-routec-room-entry-unready': 'true',
          'data-oysterun-clean-session-room-entry-unready': 'true',
          'data-oysterun-routec-raw-matrix-login-visible': 'false',
          'data-oysterun-clean-session-raw-matrix-login-visible': 'false',
          'data-oysterun-routec-manual-token-visible': 'false',
          'data-oysterun-clean-session-manual-token-visible': 'false',
          'data-oysterun-routec-homeserver-picker-visible': 'false',
          'data-oysterun-clean-session-homeserver-picker-visible': 'false',
          'data-oysterun-host-session-id': roomEntryBinding.host_session_id,
          'data-oysterun-room-id': matrixRoomId,
        }}
      />
    );
  }

  return (
    <RoomProvider key={room.roomId} value={room}>
      <IsDirectRoomProvider value={false}>
        <div
          aria-hidden={!chatVisible}
          data-oysterun-session-workspace-chat-mounted="true"
          data-oysterun-session-workspace-chat-visible={String(chatVisible)}
          style={{ display: chatVisible ? 'contents' : 'none' }}
        >
          <OysterunChatVisibleContext.Provider value={chatVisible}>
            <OysterunChatVisitEpochContext.Provider value={chatVisitEpoch}>
              <Room />
            </OysterunChatVisitEpochContext.Provider>
          </OysterunChatVisibleContext.Provider>
        </div>
        {/* A Host page kept inside the Chat workspace fills the whole workspace
          exactly as when it is opened directly (R1027-OW1). The wrapper stays
          mounted and is hidden while Chat is the visible page, so an outgoing
          Host page never paints inside the Chat layout (R1027-OW12). */}
        <div
          data-oysterun-session-workspace-host-page="true"
          style={{ ...OYSTERUN_HOST_PAGE_CONTAINER_STYLE, display: chatVisible ? 'none' : 'flex' }}
        >
          <Outlet />
        </div>
      </IsDirectRoomProvider>
    </RoomProvider>
  );
}

function OysterunPageNotFound() {
  return (
    <OysterunRecoveryPage
      state="page_not_found"
      title="Page not found"
      message="This Oysterun page could not be found."
      testId="oysterun-recovery-page-not-found"
      proofAttributes={{
        'data-oysterun-recovery-catch-all': 'true',
      }}
    />
  );
}

function OysterunLegacySessionAliasRoute() {
  const location = useLocation();
  const target = buildLegacySessionAliasTarget(location.pathname, location.search);
  return target ? <Navigate to={target} replace /> : <OysterunPageNotFound />;
}

function OysterunUnifiedAppRoot() {
  const location = useLocation();
  // Runs before the routes below render, so a Chat mounted by this
  // navigation already knows it was entered in-app.
  noteOysterunRouterLocation(location.key);
  // P450: the lifecycle result notice shown after sign-in opens the Update
  // block inside the app, so the notice stays until ×.
  const navigate = useNavigate();
  useEffect(() => {
    setOysterunLifecycleResultNavigate(navigate);
    setOysterunAppNavigate(navigate);
    return () => {
      setOysterunLifecycleResultNavigate(null);
      setOysterunAppNavigate(null);
    };
  }, [navigate]);
  return (
    <OysterunNavigationBlockerHost>
      <OysterunHostPageNotifications />
      <OysterunAutomaticUpdateCheck />
      <OysterunEntryNoticeProvider><Outlet /></OysterunEntryNoticeProvider>
    </OysterunNavigationBlockerHost>
  );
}

// P421: a function page opened before any Chat has mounted still shows the
// Session sidebar. Choosing a Session opens its Chat, which mounts the Chat
// client and its own sidebar shell. "Current" stays on the last Chat viewed in
// this browser while that Session still runs (the entry rule's last Chat).
function OysterunColdSessionShell({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate();
  const [lastChat] = useState(readOysterunLastChat);
  const lastChatRunning = (view: OysterunSessionDataView) =>
    Boolean(lastChat) &&
    view.session_rows.some((row) => row.kind === 'running' && row.session_id === lastChat);
  const [currentSessionId, setCurrentSessionId] = useState(() =>
    lastChatRunning(getOysterunSessionDataSnapshot()) ? lastChat : ''
  );
  useEffect(
    () =>
      subscribeOysterunSessionData((view) => {
        if (view.core_status === 'ready') setCurrentSessionId(lastChatRunning(view) ? lastChat : '');
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lastChat]
  );
  const openSessionChat = useCallback(
    (sessionId: string) => navigate(getOysterunHostSessionChatPathForSession(sessionId)),
    [navigate]
  );
  return (
    <OysterunSessionShellProvider
      currentSessionId={currentSessionId}
      onSelectSession={openSessionChat}
      transitionPending={false}
    >
      {children}
    </OysterunSessionShellProvider>
  );
}

// Standalone entry remains cold. After a clean Chat has mounted, this parent
// stays mounted across every /app/* route so Chat state and subscriptions live.
function OysterunClientRoute({ nav }: { nav?: React.ReactNode }) {
  const location = useLocation();
  // ClientRoot can publish its initial binding after this parent mounts.
  // Use the committed clean pathname for identity; do not commit a new binding.
  const currentSession =
    getOysterunHostSessionIdFromPathname(location.pathname) ||
    getOysterunRouteCRoomEntryBindingProof().host_session_id ||
    '';
  const [retainedSession, setRetainedSession] = useState(currentSession);
  if (currentSession && currentSession !== retainedSession) setRetainedSession(currentSession);
  if (!retainedSession)
    return (
      <>
        {/* R1027-OW5: the red favicon dot on Host pages, as in beta.32. Once
          a Chat is mounted, ClientNonUIFeatures owns it. */}
        <OysterunUnreadFavicon />
        {/* Without a Chat, the Chat's theme manager is not mounted; Message
          Search and the sidebar need its colour theme (grey page, spinners and
          icons without colour; Owner walk 2026-11-04). The shell owns the
          notice region, as the Chat's shell does. */}
        <OysterunSessionlessThemeManager>
          <OysterunColdSessionShell>
            <Outlet />
          </OysterunColdSessionShell>
        </OysterunSessionlessThemeManager>
      </>
    );
  return (
    <AuthRouteThemeManager>
      <ClientRoot>
        <ClientInitStorageAtom>
          <ClientRoomsNotificationPreferences>
            <ClientBindAtoms>
              <ClientNonUIFeatures>
                <CallEmbedProvider>
                  <ClientLayout nav={nav}>
                    <OysterunCleanSessionWorkspaceRoute />
                  </ClientLayout>
                  <CallStatusRenderer />
                </CallEmbedProvider>
                <SearchModalRenderer />
                <UserRoomProfileRenderer />
                <CreateRoomModalRenderer />
                <CreateSpaceModalRenderer />
                <RoomSettingsRenderer />
                <SpaceSettingsRenderer />
                <ReceiveSelfDeviceVerification />
                <AutoRestoreBackupOnVerification />
              </ClientNonUIFeatures>
            </ClientBindAtoms>
          </ClientRoomsNotificationPreferences>
        </ClientInitStorageAtom>
      </ClientRoot>
    </AuthRouteThemeManager>
  );
}

function DesktopOnlyWelcome() {
  const screenSize = useScreenSizeContext();
  return screenSize === ScreenSize.Mobile ? null : <WelcomePage />;
}

function DesktopOnlyIndexRedirect({ to }: { to: string | ((params: Record<string, string | undefined>) => string | null) }) {
  const screenSize = useScreenSizeContext();
  const params = useParams();
  if (screenSize === ScreenSize.Mobile) return null;
  const target = typeof to === 'function' ? to(params) : to;
  return target ? <Navigate to={target} replace /> : <WelcomePage />;
}

export const createRouter = (clientConfig: ClientConfig, _screenSize?: ScreenSize) => {
  const { hashRouter } = clientConfig;
  // P398: Message Search is a Chat-client page that also opens directly.
  const oysterunMigratedAppPath =
    window.location.pathname === '/app' ||
    window.location.pathname.startsWith('/app/') ||
    isOysterunMessageSearchPath(window.location.pathname);
  if (
    hasOysterunHostSessionRoute() ||
    oysterunMigratedAppPath ||
    window.location.pathname.startsWith(OYSTERUN_NO_SESSION_PATH)
  ) {
    oysterunRouteCChatShellDocument = true;
  }
  const routeCChatShell = oysterunRouteCChatShellDocument;
  const composeCinnyNavigation = (node: React.ReactNode): React.ReactNode | undefined =>
    routeCChatShell ? undefined : node;

  const routes = createRoutesFromElements(
    <Route element={<OysterunUnifiedAppRoot />} errorElement={<OysterunRouteErrorScreen />}>
      <Route
        index
        loader={() => {
          const oysterunHomePath = getHomePathWithOysterunHostSessionRoute();
          return redirect(oysterunHomePath ?? getOysterunNoSessionPath());
        }}
      />
      <Route
        element={
          <OysterunClientRoute
            nav={composeCinnyNavigation(
              <MobileFriendlyClientNav>
                <SidebarNav />
              </MobileFriendlyClientNav>
            )}
          />
        }
      >
        {/* P421 (Owner Q2 "A", Q3 "A"): both open the last running Chat,
          the first running Session, or the "No sessions yet" screen. */}
        <Route path="/app" element={<SessionsSurface />} />
        <Route path="/app/sessions" element={<SessionsSurface />} />
        <Route
          path={OYSTERUN_NO_SESSION_PATH}
          loader={() => {
            const oysterunHomePath = getHomePathWithOysterunHostSessionRoute();
            if (oysterunHomePath) return redirect(oysterunHomePath);
            return null;
          }}
          element={<SessionsSurface />}
        />
        <Route path="/app/agent-profile" element={<OysterunLegacySessionAliasRoute />} />
        <Route path="/app/session-loop" element={<OysterunLegacySessionAliasRoute />} />
        <Route path="/app/setup" element={<OysterunSetupSurface />} />
        <Route path="/app/session-setup" element={<SessionSetupSurface />} />
        <Route path="/app/settings" element={<HostPreferencesSurface />} />
        <Route path="/app/host-preferences" element={<HostPreferencesSurface />} />
        <Route path="/app/scheduler" element={<SchedulerSurface />} />
        <Route path="/app/usage" element={<UsageSurface />} />
        <Route path="/app/folder-sessions" element={<FolderSessionsSurface />} />
        <Route
          path="/app/host-preferences/voice-input-usage"
          element={<VoiceInputUsageSurface />}
        />
        <Route
          path="/app/sessions/:sessionId"
          loader={({ params }) =>
            redirect(`/app/sessions/${encodeURIComponent(params.sessionId || '')}/chat`)
          }
        />
        <Route path="/app/file-preview" element={<PreviewSurfaceRoute standalone />} />
        {/* OysterunClientRoute owns the cold notice region, while the retained
          Session shell owns the warm one. Do not add another subscriber here. */}
        <Route element={<Outlet />}>
          <Route path="/app/mail/:mailId?" element={<MailSurface />} />
          <Route path="/app/web" element={<WebsiteSurface />} />
        </Route>

        <Route
          element={
            <AuthRouteThemeManager>
              <Outlet />
            </AuthRouteThemeManager>
          }
        >
          <Route path="/app/explorer" element={<StandaloneExplorerSurface />} />
          <Route path="/app/folder-picker" element={<FolderPickerSurface />} />
          <Route path="/app/change-password" element={<ChangePasswordSurface />} />
          <Route
            path="/app/terminal"
            element={
              <React.Suspense fallback={null}>
                <TerminalSurface />
              </React.Suspense>
            }
          />
          <Route path="/app/tool-detail" element={<ToolDetailSurface />} />
        </Route>

        <Route
          loader={() => {
            const oysterunHomePath = getHomePathWithOysterunHostSessionRoute();
            return redirect(oysterunHomePath ?? getOysterunNoSessionPath());
          }}
          element={
            <>
              <AuthLayout />
              <UnAuthRouteThemeManager />
            </>
          }
        >
          <Route path={LOGIN_PATH} element={<Login />} />
          <Route path={REGISTER_PATH} element={<Register />} />
          <Route path={RESET_PASSWORD_PATH} element={<ResetPassword />} />
        </Route>

        <Route>
          <Route path="/app/browser" element={<BrowserSurface />} />
          <Route path={OYSTERUN_CLEAN_SESSION_WORKSPACE_PATH}>
            <Route path="chat" element={null} />
            <Route path="loop" element={<LoopSurface />} />
            <Route path="explorer" element={<ExplorerSurface />} />
            <Route path="profile" element={<ProfileSurface />} />
            <Route path="file-preview" element={<PreviewSurfaceRoute />} />
          </Route>
          <Route
            path={HOME_PATH}
            element={
              <PageRoot
                nav={composeCinnyNavigation(
                  <MobileFriendlyPageNav path={HOME_PATH}>
                    <Home />
                  </MobileFriendlyPageNav>
                )}
              >
                <Outlet />
              </PageRoot>
            }
          >
            <Route index element={<DesktopOnlyWelcome />} />
            <Route path={_CREATE_PATH} element={<HomeCreateRoom />} />
            <Route path={_JOIN_PATH} element={<p>join</p>} />
            <Route
              path={_SEARCH_PATH}
              element={routeCChatShell ? <OysterunMessageSearchPage /> : <HomeSearch />}
            />
            <Route
              path={_ROOM_PATH}
              element={
                <HomeRouteRoomProvider>
                  <Room />
                </HomeRouteRoomProvider>
              }
            />
          </Route>
          <Route
            path={DIRECT_PATH}
            element={
              <PageRoot
                nav={composeCinnyNavigation(
                  <MobileFriendlyPageNav path={DIRECT_PATH}>
                    <Direct />
                  </MobileFriendlyPageNav>
                )}
              >
                <Outlet />
              </PageRoot>
            }
          >
            <Route index element={<DesktopOnlyWelcome />} />
            <Route path={_CREATE_PATH} element={<DirectCreate />} />
            <Route
              path={_ROOM_PATH}
              element={
                <DirectRouteRoomProvider>
                  <Room />
                </DirectRouteRoomProvider>
              }
            />
          </Route>
          <Route
            path={SPACE_PATH}
            element={
              <RouteSpaceProvider>
                <PageRoot
                  nav={composeCinnyNavigation(
                    <MobileFriendlyPageNav path={SPACE_PATH}>
                      <Space />
                    </MobileFriendlyPageNav>
                  )}
                >
                  <Outlet />
                </PageRoot>
              </RouteSpaceProvider>
            }
          >
            <Route
              index
              element={
                <DesktopOnlyIndexRedirect
                  to={({ spaceIdOrAlias }) =>
                    spaceIdOrAlias ? getSpaceLobbyPath(spaceIdOrAlias) : null
                  }
                />
              }
            />
            <Route path={_LOBBY_PATH} element={<Lobby />} />
            <Route path={_SEARCH_PATH} element={<SpaceSearch />} />
            <Route
              path={_ROOM_PATH}
              element={
                <SpaceRouteRoomProvider>
                  <Room />
                </SpaceRouteRoomProvider>
              }
            />
          </Route>
          <Route
            path={EXPLORE_PATH}
            element={
              <PageRoot
                nav={composeCinnyNavigation(
                  <MobileFriendlyPageNav path={EXPLORE_PATH}>
                    <Explore />
                  </MobileFriendlyPageNav>
                )}
              >
                <Outlet />
              </PageRoot>
            }
          >
            <Route
              index
              element={<DesktopOnlyIndexRedirect to={getExploreFeaturedPath()} />}
            />
            <Route path={_FEATURED_PATH} element={<FeaturedRooms />} />
            <Route path={_SERVER_PATH} element={<PublicRooms />} />
          </Route>
          <Route path={CREATE_PATH} element={<Create />} />
          <Route
            path={INBOX_PATH}
            element={
              <PageRoot
                nav={composeCinnyNavigation(
                  <MobileFriendlyPageNav path={INBOX_PATH}>
                    <Inbox />
                  </MobileFriendlyPageNav>
                )}
              >
                <Outlet />
              </PageRoot>
            }
          >
            <Route
              index
              element={<DesktopOnlyIndexRedirect to={getInboxNotificationsPath()} />}
            />
            <Route path={_NOTIFICATIONS_PATH} element={<Notifications />} />
            <Route path={_INVITES_PATH} element={<Invites />} />
          </Route>
        </Route>
      </Route>
      {/* Keep the product catch-all more specific than Cinny's dynamic
          /:spaceIdOrAlias/:roomIdOrAlias route. */}
      <Route path="/app/*" element={<OysterunPageNotFound />} />
      <Route path="/*" element={<OysterunPageNotFound />} />
    </Route>
  );

  const routerBase = resolveRouterDocumentBase(oysterunDocumentRouterBase, {
    hashRouterEnabled: hashRouter?.enabled === true,
    hashRouterBasename: hashRouter?.basename,
    migratedAppPath: oysterunMigratedAppPath,
    buildBase: import.meta.env.BASE_URL,
  });
  oysterunDocumentRouterBase = routerBase;
  if (routerBase.hash) {
    return createHashRouter(routes, { basename: routerBase.basename });
  }
  return createBrowserRouter(routes, { basename: routerBase.basename });
};
