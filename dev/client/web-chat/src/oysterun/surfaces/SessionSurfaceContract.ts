export type OysterunSessionSurface =
  | 'chat'
  | 'profile'
  | 'loop'
  | 'explorer'
  | 'preview'
  | 'website';

export type OysterunSessionSurfaceContext = {
  hostSessionId: string;
  matrixRoomId: string;
  origin: string;
  surface: OysterunSessionSurface;
  path?: string;
  query?: string;
  mode?: string;
  returnPath?: string;
  focusEventId?: string;
};

export type OysterunSessionSurfaceTarget = Omit<
  OysterunSessionSurfaceContext,
  'hostSessionId' | 'matrixRoomId' | 'origin'
>;

export type OysterunSessionSurfaceAdapter = {
  request<T>(path: string, init?: RequestInit): Promise<T>;
  navigate(target: OysterunSessionSurfaceTarget, options?: { replace?: boolean }): void;
  returnToChat(options?: { focusEventId?: string }): void;
  insertComposerPath(path: string): void;
};
