import { Button, Card, CardContent, CardHeader } from "@openmemory/ui";
import {
  type ErrorComponentProps,
  Link,
  useRouter,
} from "@tanstack/react-router";
import { AlertTriangle, Compass } from "lucide-react";

function describeError(error: unknown) {
  return error instanceof Error && error.message
    ? error.message
    : "An unexpected error occurred.";
}

/** Router-level error boundary: a route crash never blanks the whole app. */
export function RouteErrorFallback({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  const stack =
    import.meta.env.DEV && error instanceof Error ? error.stack : undefined;
  return (
    <div className="mx-auto my-12 w-full max-w-lg px-3" role="alert">
      <Card className="min-w-0 overflow-hidden border-red-200 dark:border-red-900/60">
        <CardHeader className="flex-row items-center gap-2 pb-2">
          <AlertTriangle
            aria-hidden="true"
            className="h-4 w-4 shrink-0 text-red-600 dark:text-red-400"
          />
          <h2 className="text-base font-semibold tracking-tight text-foreground">
            Something went wrong
          </h2>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <p className="break-words text-sm text-muted-foreground">
            {describeError(error)}
          </p>
          {stack ? (
            <pre className="max-h-48 overflow-auto rounded-md border border-border bg-muted/50 p-2 font-mono text-[11px] text-muted-foreground">
              {stack}
            </pre>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => {
                reset();
                void router.invalidate();
              }}
              size="sm"
              type="button"
            >
              Try again
            </Button>
            <Button
              onClick={() => window.location.reload()}
              size="sm"
              type="button"
              variant="outline"
            >
              Reload
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

export function RouteNotFound() {
  return (
    <div className="mx-auto my-12 w-full max-w-lg px-3">
      <Card className="min-w-0 overflow-hidden">
        <CardHeader className="flex-row items-center gap-2 pb-2">
          <Compass
            aria-hidden="true"
            className="h-4 w-4 text-muted-foreground"
          />
          <h2 className="text-base font-semibold tracking-tight text-foreground">
            Page not found
          </h2>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <p className="text-sm text-muted-foreground">
            The requested OpenMemory view does not exist.
          </p>
          <Link
            className="inline-flex h-8 w-fit items-center justify-center rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            resetScroll
            to="/"
          >
            Go to Memories
          </Link>
        </CardContent>
      </Card>
    </div>
  );
}
