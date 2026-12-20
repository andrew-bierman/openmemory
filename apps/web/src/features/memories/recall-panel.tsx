import { Button, Card, Input } from "@openmemory/ui";
import { Send } from "lucide-react";
import { type FormEvent, useState } from "react";
import { useContextQuery, useProfileQuery } from "../workspace/queries";

export const CONTEXT_PRE_CLASS =
  "context m-0 min-w-0 max-w-full overflow-x-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted/50 px-3 py-2.5 font-mono text-xs leading-relaxed text-foreground";

/**
 * Recall query input. Its parent keys it by the URL `recallQuery`, so a URL
 * change remounts it with the new initial value (no prop-mirroring effect).
 */
export function RecallForm({
  initialQuery,
  onSubmit,
}: Readonly<{
  initialQuery: string | undefined;
  onSubmit: (query: string) => void;
}>) {
  const [draft, setDraft] = useState(initialQuery ?? "recent project context");
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onSubmit(draft);
  }
  return (
    <form
      className="toolbar grid min-w-0 grid-cols-1 gap-2.5 sm:grid-cols-[minmax(0,1fr)_auto]"
      onSubmit={submit}
    >
      <Input
        aria-label="Recall query"
        onChange={(event) => setDraft(event.target.value)}
        placeholder="Ask for context"
        value={draft}
      />
      <Button disabled={!draft.trim()} type="submit">
        <Send aria-hidden="true" className="h-3.5 w-3.5" />
        Recall
      </Button>
    </form>
  );
}

export function ContextAndProfile({
  recallQuery,
}: Readonly<{ recallQuery: string | undefined }>) {
  const contextQuery = useContextQuery(recallQuery);
  const profile = useProfileQuery().data?.summary ?? "";
  return (
    <>
      <Card className="min-w-0 overflow-hidden p-4">
        <h2 className="mb-2.5 text-sm font-semibold tracking-tight text-foreground">
          Context
        </h2>
        <pre className={CONTEXT_PRE_CLASS}>
          {contextQuery.isFetching
            ? "Assembling graph context..."
            : contextQuery.data?.context ||
              "Run recall to assemble graph context."}
        </pre>
      </Card>
      <Card className="min-w-0 overflow-hidden p-4">
        <h2 className="mb-2.5 text-sm font-semibold tracking-tight text-foreground">
          Profile
        </h2>
        <pre className={CONTEXT_PRE_CLASS}>{profile || "No profile yet."}</pre>
      </Card>
    </>
  );
}
