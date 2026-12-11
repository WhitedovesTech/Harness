export interface ClerkSignInProps {
  forceRedirectUrl?: string;
  signUpForceRedirectUrl?: string;
}

export function resolveClerkSignInProps(href: string): ClerkSignInProps {
  // Set sign-up's redirect too; switching from sign-in otherwise falls back to the modal's opening URL.
  return { forceRedirectUrl: href, signUpForceRedirectUrl: href };
}
