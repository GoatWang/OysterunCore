import { OYSTERUN_CHAT_TITLE_STYLE } from '../../OysterunPageTitle';
import { OysterunArrow } from '../../OysterunControls';
// P398: the Message Search page of the Chat client (/home/search/). Back goes
// to the Session's Chat when the search was opened from it. P421: Search all
// Sessions is a first-level page and starts with the sidebar toggle.
import React, { useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Box, Icon, Icons, Scroll, Text } from 'folds';
import { Page, PageContent, PageContentCenter, PageHeader } from '../../../app/components/page';
import { ScreenSize, useScreenSizeContext } from '../../../app/hooks/useScreenSize';
import { getOysterunHostSessionChatPathForSession } from '../../OysterunHostClient';
import { OysterunPageSidebarToggle } from '../../OysterunSessionSwitcher';
import { OysterunMessageSearch, useOysterunMessageSearchOpen } from './OysterunMessageSearch';

// The Sessions page workspace background (OriginalStandalone.css
// `.standalone-workspace.collection-workspace`); the search page uses exactly it.
export const OYSTERUN_SESSIONS_WORKSPACE_BACKGROUND = '#f4ecdd';

export function OysterunMessageSearchPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const scrollRef = useRef<HTMLDivElement>(null);
  const screenSize = useScreenSizeContext();
  const openResult = useOysterunMessageSearchOpen();
  const sessionId = searchParams.get('session_id') || '';
  const fromSessionChat = Boolean(sessionId) && searchParams.get('entry') !== 'all';
  const backTarget = fromSessionChat ? getOysterunHostSessionChatPathForSession(sessionId) : '';

  return (
    <Page
      data-oysterun-message-search-page="true"
      style={{ backgroundColor: OYSTERUN_SESSIONS_WORKSPACE_BACKGROUND }}
    >
      <PageHeader balance>
        <Box grow="Yes" alignItems="Center" gap="200">
          <Box>
            {fromSessionChat ? (
            <OysterunArrow
              onClick={() => navigate(backTarget)}
              aria-label="Previous Page"

              title="Previous Page"
              data-testid="oysterun-routec-search-previous-page"
              data-oysterun-routec-search-previous-page-target={backTarget} />
            ) : (
              <OysterunPageSidebarToggle />
            )}
          </Box>
          <Box justifyContent="Center" alignItems="Center" gap="200">
            {screenSize !== ScreenSize.Mobile && <Icon size="400" src={Icons.Search} />}
            <Text size="H3" truncate style={OYSTERUN_CHAT_TITLE_STYLE}>
              Message Search
            </Text>
          </Box>
          <Box grow="Yes" basis="No" />
        </Box>
      </PageHeader>
      <Box style={{ position: 'relative' }} grow="Yes">
        <Scroll ref={scrollRef} hideTrack visibility="Hover">
          <PageContent>
            <PageContentCenter>
              <OysterunMessageSearch onOpenResult={openResult} />
            </PageContentCenter>
          </PageContent>
        </Scroll>
      </Box>
    </Page>
  );
}
