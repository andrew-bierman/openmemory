import { IngestConversationSchema, IngestSourceSchema } from "@openmemory/core";
import {
  Button,
  Card,
  Input,
  Label,
  LearnMore,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
} from "@openmemory/ui";
import { useForm } from "@tanstack/react-form";
import { useMutation } from "@tanstack/react-query";
import { FileText, MessagesSquare } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { firstFieldError } from "../../lib/form-errors";
import { useIsClient } from "../../lib/use-is-client";
import { useWorkspaceInvalidation } from "../workspace/queries";
import {
  useWorkspace,
  useWorkspaceFeedback,
} from "../workspace/workspace-context";
import { SourceIngestSummaryPanel } from "./source-ingest-summary";
import { parseConversationTranscript } from "./transcript";

type IngestMode = "document" | "conversation";

type IngestValues = {
  content: string;
  conversationId: string;
  mode: IngestMode;
  source: string;
};

const newConversationId = () => `conversation-${crypto.randomUUID()}`;
const CONVERSATION_PLACEHOLDER =
  "user: What should OpenMemory remember?\nassistant: It should link facts, decisions, and source chunks across AI chats.";

const sourceSchema = IngestSourceSchema.shape.source.removeDefault();
const contentSchema = IngestSourceSchema.shape.content;
const conversationIdSchema = IngestConversationSchema.shape.conversationId;

function FieldError({ errors }: Readonly<{ errors: readonly unknown[] }>) {
  const message = firstFieldError(errors);
  return message ? (
    <p className="m-0 text-xs text-destructive" role="alert">
      {message}
    </p>
  ) : null;
}

function useIngestSource() {
  const { api } = useWorkspace();
  const { reportError, setError } = useWorkspaceFeedback();
  const { invalidateMemoryGraph } = useWorkspaceInvalidation();
  return useMutation({
    mutationFn: (input: IngestValues) =>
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

function IngestHelp() {
  return (
    <LearnMore iconOnly title="Ingest sources">
      <p className="m-0">
        Conversations are parsed line by line as <code>role: message</code>
        (user, assistant, system, developer, tool). Lines without a role are
        treated as user messages.
      </p>
      <p className="m-0">
        Documents are chunked and indexed into memories, graph edges, and the
        semantic index. Re-using a conversation id appends to that conversation.
      </p>
    </LearnMore>
  );
}

/** Source & conversation ingestion form plus the last ingest summary. */
export function IngestPage() {
  // The generated id is only shown once hydrated, so server HTML and the
  // hydration pass agree; user edits override it until the next submit.
  const isClient = useIsClient();
  const [generatedId, setGeneratedId] = useState(newConversationId);
  const ingest = useIngestSource();
  const form = useForm({
    defaultValues: {
      content: "",
      conversationId: "",
      mode: "conversation",
      source: "conversation",
    } as IngestValues,
    onSubmit: async ({ formApi, value }) => {
      if (ingest.isPending) {
        return;
      }
      const conversationId = value.conversationId.trim() || generatedId;
      try {
        await ingest.mutateAsync({ ...value, conversationId });
      } catch {
        // Reported through onError.
        return;
      }
      toast.success("Source ingested");
      formApi.setFieldValue("content", "");
      if (value.mode === "conversation") {
        formApi.setFieldValue("conversationId", "");
        setGeneratedId(newConversationId());
      }
    },
  });

  return (
    <Card className="panel flex min-w-0 flex-col gap-4 overflow-hidden p-4 sm:p-5">
      <form
        className="flex flex-col gap-3.5"
        onSubmit={(event) => {
          event.preventDefault();
          void form.handleSubmit();
        }}
      >
        <div className="flex items-center gap-1">
          <h2 className="text-base font-semibold tracking-tight text-foreground">
            Ingest Source
          </h2>
          <IngestHelp />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <form.Field name="mode">
            {(field) => (
              <div className="grid gap-1.5">
                <Label htmlFor="ingestMode">Mode</Label>
                <Select
                  onValueChange={(next) =>
                    field.handleChange(
                      next === "document" ? "document" : "conversation",
                    )
                  }
                  value={field.state.value}
                >
                  <SelectTrigger className="h-10 sm:h-9" id="ingestMode">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="conversation">
                      <MessagesSquare aria-hidden="true" className="size-4" />
                      Conversation
                    </SelectItem>
                    <SelectItem value="document">
                      <FileText aria-hidden="true" className="size-4" />
                      Document
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
          </form.Field>
          <form.Field name="source" validators={{ onChange: sourceSchema }}>
            {(field) => (
              <div className="grid gap-1.5">
                <Label htmlFor="ingestSource">Source</Label>
                <Input
                  aria-invalid={field.state.meta.errors.length > 0}
                  className="h-10 sm:h-9"
                  id="ingestSource"
                  name={field.name}
                  onBlur={field.handleBlur}
                  onChange={(event) => field.handleChange(event.target.value)}
                  value={field.state.value}
                />
                <FieldError errors={field.state.meta.errors} />
              </div>
            )}
          </form.Field>
          <form.Subscribe selector={(state) => state.values.mode}>
            {(mode) =>
              mode === "conversation" ? (
                <form.Field name="conversationId">
                  {(field) => {
                    const value =
                      field.state.value || (isClient ? generatedId : "");
                    const parsed = conversationIdSchema.safeParse(value);
                    const error = parsed.success
                      ? null
                      : firstFieldError(parsed.error.issues);
                    return (
                      <div className="grid gap-1.5 sm:col-span-2">
                        <Label htmlFor="ingestConversationId">
                          Conversation id
                        </Label>
                        <Input
                          className="h-10 sm:h-9"
                          id="ingestConversationId"
                          name={field.name}
                          onBlur={field.handleBlur}
                          onChange={(event) =>
                            field.handleChange(event.target.value)
                          }
                          required
                          value={value}
                        />
                        {field.state.meta.isTouched && error ? (
                          <FieldError errors={[error]} />
                        ) : null}
                      </div>
                    );
                  }}
                </form.Field>
              ) : null
            }
          </form.Subscribe>
        </div>
        <form.Subscribe selector={(state) => state.values.mode}>
          {(mode) => (
            <form.Field name="content" validators={{ onBlur: contentSchema }}>
              {(field) => (
                <div className="grid gap-1.5">
                  <Label htmlFor="ingestContent">Content</Label>
                  <Textarea
                    aria-invalid={field.state.meta.errors.length > 0}
                    id="ingestContent"
                    name={field.name}
                    onBlur={field.handleBlur}
                    onChange={(event) => field.handleChange(event.target.value)}
                    placeholder={
                      mode === "conversation"
                        ? CONVERSATION_PLACEHOLDER
                        : undefined
                    }
                    required
                    value={field.state.value}
                  />
                  <FieldError errors={field.state.meta.errors} />
                </div>
              )}
            </form.Field>
          )}
        </form.Subscribe>
        <form.Subscribe
          selector={(state) => ({
            canSubmit: state.canSubmit,
            content: state.values.content,
          })}
        >
          {({ canSubmit, content }) => (
            <div>
              <Button
                className="h-10 sm:h-9"
                disabled={ingest.isPending || !canSubmit || !content.trim()}
                type="submit"
              >
                Ingest
              </Button>
            </div>
          )}
        </form.Subscribe>
      </form>
      <SourceIngestSummaryPanel
        isPending={ingest.isPending}
        result={ingest.data ?? null}
      />
    </Card>
  );
}
