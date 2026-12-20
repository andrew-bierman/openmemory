import { safeGitHubIssueUrl } from "../../lib/urls";

export const ERROR_BANNER_CLASS =
  "min-w-0 break-words rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200";

const LIMIT_MARKER = " Request an increase via GitHub: ";

export function ErrorBanner({ message }: Readonly<{ message: string }>) {
  const markerIndex = message.indexOf(LIMIT_MARKER);
  const inlineUrl =
    markerIndex >= 0
      ? safeGitHubIssueUrl(
          message.slice(markerIndex + LIMIT_MARKER.length).trim(),
        )
      : undefined;
  const displayMessage =
    inlineUrl && markerIndex >= 0 ? message.slice(0, markerIndex) : message;

  return (
    <div className={ERROR_BANNER_CLASS} role="alert">
      <span>{displayMessage}</span>
      {inlineUrl ? (
        <>
          {" "}
          <a
            className="font-medium underline underline-offset-4"
            href={inlineUrl}
            rel="noopener noreferrer"
            target="_blank"
          >
            Request a higher limit on GitHub
          </a>
        </>
      ) : null}
    </div>
  );
}
