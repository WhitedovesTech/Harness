// The only place the UI reads the signed-in account from. The auth worker replaces these two
// stubs with the real session: `useAccountProfile` returns null while signed out, and `signOut`
// ends the session. Everything else (profile menu, Settings → Account) already goes through them.
export interface AccountProfile {
  readonly email: string;
  readonly displayName: string | null;
}

export function useAccountProfile(): AccountProfile | null {
  return null;
}

export async function signOut(): Promise<void> {}
