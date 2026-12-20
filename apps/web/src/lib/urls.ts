/** Pure URL helpers shared by the dashboard (no React components here). */
export function safeGitHubIssueUrl(
  url: string | undefined,
): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    if (
      parsed.origin === "https://github.com" &&
      !parsed.username &&
      !parsed.password &&
      !parsed.port &&
      /^\/[a-zA-Z0-9-]+\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\/issues\/new$/.test(
        parsed.pathname,
      )
    ) {
      return parsed.href;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function safeAvatarUrl(
  url: string | null | undefined,
): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol === "https:" && !parsed.username && !parsed.password) {
      return parsed.href;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function buildLoginHref(apiUrl: string, redirectPath?: string) {
  const trimmed = cleanBaseUrl(apiUrl.trim());
  const currentOrigin =
    typeof window !== "undefined" ? cleanBaseUrl(window.location.origin) : "";

  let base = "/login";
  if (trimmed) {
    try {
      const parsed = new URL(trimmed);
      const isHttp =
        parsed.protocol === "http:" || parsed.protocol === "https:";
      if (isHttp && !parsed.username && !parsed.password) {
        const normalized = `${parsed.origin}${cleanBaseUrl(parsed.pathname)}`;
        base =
          currentOrigin && normalized === currentOrigin
            ? "/login"
            : `${normalized}/login`;
      }
    } catch {
      base = "/login";
    }
  }

  if (
    !redirectPath ||
    !redirectPath.startsWith("/") ||
    /^\/[\\/]/.test(redirectPath) ||
    /[\r\n\t]/.test(redirectPath) ||
    redirectPath === "/"
  ) {
    return base;
  }
  return `${base}?redirect=${encodeURIComponent(redirectPath)}`;
}

export function cleanBaseUrl(apiUrl: string) {
  return apiUrl.replace(/\/+$/, "");
}
