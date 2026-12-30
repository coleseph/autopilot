import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { QueryClient } from '../data/client';
import { runBeforeSignOut } from '../notifications/sign-out-hook';
import type { SessionView } from '../session/machine';

/** What the shell needs from the session core (T-910): its view, and a way out. */
export interface SessionPort {
  view(): SessionView;
  subscribe(listener: (view: SessionView) => void): () => void;
  signOut(): Promise<void>;
  /** Sign-in through the system browser (T-910); absent where the shell cannot sign in. */
  signIn?(): Promise<void>;
}

interface Binding {
  readonly view: SessionView;
  readonly signOut: () => Promise<void>;
  /** Null where this session cannot sign in. */
  readonly signIn: (() => Promise<void>) | null;
}

const BindingContext = createContext<Binding | null>(null);

/**
 * Ties the cache to the session (T-912 section 5, point 4). A signed-in user id binds the cache to
 * that user, and a different id clears it. Any state that holds no signed-in user clears it, and so
 * does sign-out, so the next person on the phone never sees the last person's data.
 */
export function SessionBinding({
  session,
  client,
  onSessionEnd,
  children,
}: {
  readonly session: SessionPort;
  readonly client: QueryClient;
  /**
   * Runs whenever the session ends: on sign-out, and on any state that holds no signed-in user. The
   * step-up provider passes its `dismiss` here, so a prompt left open never resumes after sign-out.
   */
  readonly onSessionEnd?: () => void;
  readonly children: ReactNode;
}) {
  const endRef = useRef(onSessionEnd);
  endRef.current = onSessionEnd;
  const [view, setView] = useState<SessionView>(() => session.view());
  useEffect(() => {
    const apply = (next: SessionView) => {
      if (next.state === 'signed_in') {
        if (next.userId !== null) client.bindUser(next.userId);
      } else if (next.state !== 'starting') {
        client.bindUser(null);
        endRef.current?.();
      }
      setView(next);
    };
    apply(session.view());
    return session.subscribe(apply);
  }, [session, client]);
  const value = useMemo<Binding>(
    () => ({
      view,
      signIn: session.signIn === undefined ? null : () => session.signIn?.() ?? Promise.resolve(),
      signOut: async () => {
        // While the bearer token still works: the phone's push token is removed (T-935 D3).
        await runBeforeSignOut();
        await session.signOut();
        client.clear();
        endRef.current?.();
      },
    }),
    [view, session, client],
  );
  return <BindingContext.Provider value={value}>{children}</BindingContext.Provider>;
}

export function useSession(): Binding {
  const binding = useContext(BindingContext);
  if (binding === null) throw new Error('useSession needs a SessionBinding above it');
  return binding;
}

/** For a header that shows the account entry only once a session is mounted above it. */
export function useOptionalSession(): Binding | null {
  return useContext(BindingContext);
}
