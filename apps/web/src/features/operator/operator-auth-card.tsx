import type { OperatorSession } from "@openmemory/client";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  InfoTooltip,
  Input,
  Label,
} from "@openmemory/ui";
import { ShieldCheck } from "lucide-react";
import { type FormEvent, useState } from "react";

const AUTH_METHOD_LABELS: Record<OperatorSession["authMethod"], string> = {
  cloudflare_access: "Cloudflare Access",
  local_dev: "Local development",
  operator_secret: "Operator secret",
};

export function OperatorAuthCard({
  hasSecret,
  isChecking,
  onClearSecret,
  onSubmitSecret,
  session,
}: Readonly<{
  hasSecret: boolean;
  isChecking: boolean;
  onClearSecret: () => void;
  onSubmitSecret: (secret: string) => void;
  session: OperatorSession | null | undefined;
}>) {
  const [draft, setDraft] = useState("");
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const secret = draft.trim();
    if (secret) {
      onSubmitSecret(secret);
      setDraft("");
    }
  }
  return (
    <Card className="min-w-0 overflow-hidden">
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 pb-3">
        <div className="flex min-w-0 items-center gap-2">
          <ShieldCheck
            aria-hidden="true"
            className="h-4 w-4 text-muted-foreground"
          />
          <h2 className="text-base font-semibold tracking-tight text-foreground">
            Operator access
          </h2>
        </div>
        <Badge variant={session ? "default" : "outline"}>
          {isChecking
            ? "Checking…"
            : session
              ? AUTH_METHOD_LABELS[session.authMethod]
              : "Not authorized"}
        </Badge>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {session ? (
          <p className="m-0 text-sm text-muted-foreground">
            Signed in as{" "}
            <strong className="font-medium text-foreground">
              {session.actorEmail}
            </strong>
          </p>
        ) : (
          <p className="m-0 flex items-center gap-1 text-sm text-muted-foreground">
            Cloudflare Access or break-glass secret
            <InfoTooltip
              content="Use your Cloudflare Access session, or enter the break-glass operator secret. The secret stays in memory for this tab only."
              label="About operator access"
            />
          </p>
        )}
        {session?.authMethod === "cloudflare_access" ? null : (
          <form
            className="flex min-w-0 flex-wrap items-end gap-2"
            onSubmit={submit}
          >
            <div className="grid min-w-0 flex-1 gap-1.5">
              <Label htmlFor="operator-secret">Operator secret</Label>
              <Input
                autoComplete="off"
                id="operator-secret"
                onChange={(event) => setDraft(event.target.value)}
                placeholder={hasSecret ? "Secret set for this tab" : "Optional"}
                type="password"
                value={draft}
              />
            </div>
            <Button
              className="h-10 sm:h-8"
              disabled={!draft.trim()}
              size="sm"
              type="submit"
            >
              Use secret
            </Button>
            {hasSecret ? (
              <Button
                onClick={onClearSecret}
                size="sm"
                type="button"
                variant="outline"
              >
                Forget secret
              </Button>
            ) : null}
          </form>
        )}
      </CardContent>
    </Card>
  );
}
