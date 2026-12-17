export type WebsiteBrowserOpenInput = {
  event: { preventDefault(): void };
  entryPath: string;
  browserPath: string;
  access?: string;
  internal: boolean;
  directSite?: boolean;
  origin: string;
  navigate(path: string): void;
  openPopup(url: string, target: string, features?: string): Window | null;
};

export function websiteBrowserDestination(
  entryPath: string,
  browserPath: string,
  access: string | undefined,
  directSite = false
): string {
  return directSite || access === 'public' || access === 'password' ? entryPath : browserPath;
}

// P457: the tab must open at its final address inside the click; iOS Safari does
// not follow a page opened blank and redirected later. Public and password sites
// need no handoff. Desktop Mail, Web and the chat Website menu also open owner sites directly.
export function openWebsiteBrowser({
  event,
  entryPath,
  browserPath,
  access,
  internal,
  directSite,
  origin,
  navigate,
  openPopup,
}: WebsiteBrowserOpenInput): void {
  event.preventDefault();
  if (internal) {
    navigate(browserPath);
    return;
  }
  openPopup(
    new URL(websiteBrowserDestination(entryPath, browserPath, access, directSite), origin).toString(),
    '_blank',
    'noopener,noreferrer'
  );
}
