import type { ReadinessSnapshot } from "@openmemory/client";

export const AMBER_BADGE_CLASS =
  "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200";
export const SECTION_LABEL_CLASS =
  "text-[11px] font-semibold uppercase tracking-wide text-muted-foreground";
export const PANEL_SECTION_CLASS =
  "grid min-w-0 gap-3 rounded-lg border border-border bg-card p-4 shadow-xs";

export function statusDotClass(good: boolean) {
  return good
    ? "h-2 w-2 shrink-0 rounded-full bg-emerald-500"
    : "h-2 w-2 shrink-0 rounded-full bg-amber-500";
}

export function formatBindingLabel(value: string) {
  return value
    .replace(/([A-Z])/g, " $1")
    .replace(/^./, (letter) => letter.toUpperCase());
}

export function formatProviderStatus(
  provider?: ReadinessSnapshot["auth"]["socialProviders"]["github"],
) {
  switch (provider?.status) {
    case "ready":
      return "ready";
    case "partial":
      return "partial";
    case "missing":
      return "not configured";
    default:
      return "unknown";
  }
}

const WARNING_LABELS: Record<string, string> = {
  github_oauth_provider_partial:
    "GitHub OAuth provider is missing an id or secret",
  google_oauth_provider_partial:
    "Google OAuth provider is missing an id or secret",
  rerank_model_requires_workers_ai: "Rerank model requires Workers AI",
};

export function formatWarningLabel(value: string) {
  return (
    WARNING_LABELS[value] ??
    value
      .split("_")
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ")
  );
}

export function formatSemanticIndexStatus(
  status?: ReadinessSnapshot["semanticIndex"]["status"],
) {
  switch (status) {
    case "current":
      return "Current";
    case "needs_repair":
      return "Needs repair";
    case "unchecked":
      return "Needs check";
    case "unconfigured":
      return "Unconfigured";
    default:
      return "Loading";
  }
}

export function formatRerankCardValue(
  rerank: ReadinessSnapshot["rerank"] | null,
) {
  switch (rerank?.status) {
    case "enabled":
      return `${rerank.timeoutMs}ms budget`;
    case "misconfigured":
      return "Workers AI missing";
    case "disabled":
      return "Deterministic fallback";
    default:
      return "Loading";
  }
}
