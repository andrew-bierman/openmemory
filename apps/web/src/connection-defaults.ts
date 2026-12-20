export const DEFAULT_API_URL = "http://127.0.0.1:54150";

export function getProductionDefaultApiUrl(
  location: Pick<Location, "hostname" | "origin" | "protocol">,
) {
  if (location.protocol !== "https:" || isLocalHostname(location.hostname)) {
    return null;
  }

  return location.origin;
}

export function resolveBrowserApiUrl(
  storedApiUrl: string | null | undefined,
  location: Pick<Location, "hostname" | "origin" | "protocol">,
) {
  const trimmed = storedApiUrl?.trim() ?? "";
  const productionOrigin = getProductionDefaultApiUrl(location);

  if (productionOrigin) {
    if (!trimmed || isLocalApiUrl(trimmed)) {
      return productionOrigin;
    }

    return trimmed;
  }

  return trimmed || DEFAULT_API_URL;
}

export function isLocalApiUrl(apiUrl: string) {
  try {
    return isLocalHostname(new URL(apiUrl).hostname);
  } catch {
    return false;
  }
}

const LOCALHOST_SUBDOMAIN_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.localhost$/;

export function isLocalHostname(hostname: string) {
  const normalized = hostname.trim().toLowerCase();
  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "::1" ||
    normalized === "[::1]" ||
    LOCALHOST_SUBDOMAIN_PATTERN.test(normalized)
  );
}
