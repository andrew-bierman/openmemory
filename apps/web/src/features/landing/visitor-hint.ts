import { createIsomorphicFn } from "@tanstack/react-start";
import { getCookie, getRequestUrl } from "@tanstack/react-start/server";
import { isLocalHostname } from "../../connection-defaults";

/**
 * What the server should render at `/` before the browser resolves the
 * session: the marketing page for signed-out visitors, the workspace for
 * anyone with a session cookie or on a local/self-host loopback origin.
 * `null` on the client: the session query decides there.
 */
export type VisitorHint = "landing" | "workspace" | null;

const SESSION_COOKIES = [
  "better-auth.session_token",
  "__Secure-better-auth.session_token",
] as const;

export const readVisitorHint = createIsomorphicFn()
  .server((): VisitorHint => {
    if (isLocalHostname(getRequestUrl().hostname)) {
      return "workspace";
    }
    return SESSION_COOKIES.some((name) => Boolean(getCookie(name)))
      ? "workspace"
      : "landing";
  })
  .client((): VisitorHint => null);

/** The page origin on both server (request URL) and client (location). */
export const readPageOrigin = createIsomorphicFn()
  .server(() => getRequestUrl().origin)
  .client(() => window.location.origin);
