import { Button, Card, Input, Label, NativeSelect, Textarea } from "@openmemory/ui";
import { useMutation } from "@tanstack/react-query";
import { type FormEvent, useRef, useState } from "react";
import { toast } from "sonner";
import { useIsClient } from "../../lib/use-is-client";
import { useWorkspaceInvalidation } from "../workspace/queries";
import {
  useWorkspace,
  useWorkspaceFeedback,
} from "../workspace/workspace-context";
import { SourceIngestSummaryPanel } from "./source-ingest-summary";
import { parseConversationTranscript } from "./transcript";

type IngestMode = "document" | "conversation";

const newConversationId = () => `conversation-${crypto.randomUUID()}`;
const CONVERSATION_PLACEHOLDER =
  "user: What should OpenMemory remember?\nassistant: It should link facts, decisions, and source chunks across AI chats.";

function useIngestSource() {
  const { api } = useWorkspace();
  const { reportError, setError } = useWorkspaceFeedback();
  const { invalidateMemoryGraph } = useWorkspaceInvalidation();
  return useMutation({
    mutationFn: (input: {
      content: string;
      conversationId: string;
      mode: IngestMode;
      source: string;
    }) =>
      input.mode === "conversation"
        ? api.ingestConversation({
            conversationId: input.conversationId,
            messages: parseConversationTranscript(input.content),
            source: input.source || "conversation",
            tags: [],
          })
        : api.ingestSource({
            content: input.content,
            source: input.source || "document",
            tags: [],
          }),
    onError: reportError,
    onMutate: () => setError(null),
    onSuccess: invalidateMemoryGraph,
  });
}

/** Source & conversation ingestion form plus the last ingest summary. */
export function IngestPage() {
  const [content, setContent] = useState("");
  const [mode, setMode] = useState<IngestMode>("conversation");
  const [source, setSource] = useState("conversation");
  // The generated id is only shown once hydrated, so server HTML and the
  // hydration pass agree; user edits override it until the next submit.
  const isClient = useIsClient();
  const [generatedId, setGeneratedId] = useState(newConversationId);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const ingest = useIngestSource();
  const inFlight = useRef(false);
  const effectiveConversationId =
    conversationId ?? (isClient ? generatedId : "");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || ingest.isPending) {
      return;
    }
    inFlight.current = true;
    try {
      await ingest.mutateAsync({
        content,
        conversationId: effectiveConversationId,
        mode,
        source,
      });
      setContent("");
      if (mode === "conversation") {
        setConversationId(null);
        setGeneratedId(newConversationId());
      }
      toast.success("Source ingested");
    } catch {
      // Reported through onError.
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <Card className="panel flex min-w-0 flex-col gap-4 overflow-hidden p-4 sm:p-5">
      <form className="flex flex-col gap-3.5" onSubmit={submit}>
        <h2 className="text-base font-semibold tracking-tight text-foreground">
          Ingest Source
        </h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label htmlFor="ingestMode">Mode</Label>
            <NativeSelect
              id="ingestMode"
              onChange={(event) =>
                setMode(
                  event.target.value === "document"
                    ? "document"
                    : "conversation",
                )
              }
              value={mode}
            >
              <option value="conversation">Conversation</option>
              <option value="document">Document</option>
            </NativeSelect>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="ingestSource">Source</Label>
            <Input
              id="ingestSource"
              onChange={(event) => setSource(event.target.value)}
              value={source}
            />
          </div>
          {mode === "conversation" ? (
            <div className="grid gap-1.5 sm:col-span-2">
              <Label htmlFor="ingestConversationId">Conversation id</Label>
              <Input
                id="ingestConversationId"
                onChange={(event) => setConversationId(event.target.value)}
                required
                value={effectiveConversationId}
              />
            </div>
          ) : null}
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="ingestContent">Content</Label>
          <Textarea
            id="ingestContent"
            onChange={(event) => setContent(event.target.value)}
            placeholder={
              mode === "conversation" ? CONVERSATION_PLACEHOLDER : undefined
            }
            required
            value={content}
          />
        </div>
        <div>
          <Button
            disabled={
              ingest.isPending ||
              !content.trim() ||
              (mode === "conversation" && !effectiveConversationId.trim())
            }
            type="submit"
          >
            Ingest
          </Button>
        </div>
      </form>
      <SourceIngestSummaryPanel result={ingest.data ?? null} />
    </Card>
  );
}
