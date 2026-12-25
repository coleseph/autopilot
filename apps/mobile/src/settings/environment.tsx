/** What the settings screens need from the app root (T-931): this phone's pairing, and sign-out. */
import { createContext, useContext, type ReactNode } from 'react';

export interface ThisPhone {
  /** The pairing id the API knows this phone by; null when signed out. */
  readonly pairingId: () => string | null;
  /** Revokes this phone's pairing, then wipes everything held here (T-910 section 5). */
  readonly signOut: () => Promise<void>;
}

const Context = createContext<ThisPhone | null>(null);

export function ThisPhoneProvider({
  phone,
  children,
}: {
  readonly phone: ThisPhone;
  readonly children: ReactNode;
}) {
  return <Context.Provider value={phone}>{children}</Context.Provider>;
}

export function useThisPhone(): ThisPhone {
  const found = useContext(Context);
  if (found === null) throw new Error('useThisPhone needs a ThisPhoneProvider above it');
  return found;
}
