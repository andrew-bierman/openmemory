import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  InfoTooltip,
} from "@openmemory/ui";
import { Glasses } from "lucide-react";
import { formatError } from "../../lib/format";
import { useWorkspace } from "../workspace/workspace-context";
import { lensLabel } from "./lens-model";
import { EMPTY_LENSES, useActiveLens, useLensesQuery } from "./lens-queries";
import { useSwitchLens } from "./use-switch-lens";

/** Not a valid lens id, so no lens can have it. */
const ALL_VALUE = "";

function LensListStatus() {
  const query = useLensesQuery();
  if (query.isPending) {
    return <DropdownMenuItem disabled>Loading lenses…</DropdownMenuItem>;
  }
  if (query.isError && !query.data) {
    return (
      <DropdownMenuItem
        onSelect={(event) => {
          event.preventDefault();
          void query.refetch();
        }}
      >
        <span className="text-destructive">
          Couldn’t load lenses: {formatError(query.error)}. Retry
        </span>
      </DropdownMenuItem>
    );
  }
  return query.data?.length === 0 ? (
    <DropdownMenuItem disabled>No lenses yet</DropdownMenuItem>
  ) : null;
}

/** Header menu that picks the lens every page reads through. */
export function LensMenu() {
  const { canQueryTenant } = useWorkspace();
  const switchLens = useSwitchLens();
  const lenses = useLensesQuery().data ?? EMPTY_LENSES;
  const { lens, lensId } = useActiveLens();
  if (!canQueryTenant) {
    return null;
  }
  const current = lens ? lensLabel(lens) : (lensId ?? "All memories");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          aria-label={`Lens: ${current}`}
          className="h-10 min-w-10 px-2.5 sm:h-8 sm:min-w-8"
          data-testid="lens-menu"
          size="sm"
          type="button"
          variant="outline"
        >
          <Glasses aria-hidden="true" className="size-4" />
          <span className="hidden max-w-40 truncate md:inline">
            {lensId ? current : "Lens"}
          </span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-64 max-w-[calc(100vw-1.5rem)]"
      >
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          Read through a lens
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup
          onValueChange={(value) => switchLens(value || null)}
          value={lensId ?? ALL_VALUE}
        >
          <DropdownMenuRadioItem value={ALL_VALUE}>
            All memories
          </DropdownMenuRadioItem>
          {lenses.map((item) => (
            <DropdownMenuRadioItem key={item.id} value={item.id}>
              <span className="truncate">{lensLabel(item)}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <LensListStatus />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Quiet strip under the header while a lens is active. */
export function LensBanner() {
  const { canQueryTenant } = useWorkspace();
  const { lens, lensId, missing } = useActiveLens();
  const switchLens = useSwitchLens();
  if (!lensId || !canQueryTenant) {
    return null;
  }
  return (
    <div
      className="flex min-w-0 flex-1 basis-72 items-center gap-2 border-b border-border bg-muted/50 px-3 py-1 text-xs text-muted-foreground sm:px-6"
      data-testid="lens-banner"
      role="status"
    >
      <Glasses aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">
        {missing ? (
          <>The lens “{lensId}” no longer exists</>
        ) : (
          <>
            <span className="font-medium text-foreground">Lens</span> ·{" "}
            {lens ? lensLabel(lens) : lensId}
          </>
        )}
      </span>
      {missing ? null : (
        <InfoTooltip
          content="A lens only changes what you see. Your memories stay as they are, and it is not a permission."
          label="About lenses"
        />
      )}
      <Button
        className="ml-auto h-8 shrink-0 px-2 text-xs sm:h-7"
        onClick={() => switchLens(null)}
        size="sm"
        type="button"
        variant="ghost"
      >
        {missing ? "Show all memories" : "Exit"}
      </Button>
    </div>
  );
}

/** Marks a figure that a lens does not narrow. Empty without a lens. */
export function AllMemoriesNote() {
  return useWorkspace().lensId === null ? null : (
    <span className="text-xs font-medium text-muted-foreground">
      All memories
    </span>
  );
}

/** Stands in for a list while the URL names a lens that is gone. */
export function MissingLensNotice() {
  const { lensId } = useActiveLens();
  const switchLens = useSwitchLens();
  return (
    <div
      className="flex min-h-56 flex-col items-center justify-center gap-3 rounded-lg border border-border bg-card px-4 py-8 text-center"
      data-testid="missing-lens"
    >
      <h3 className="m-0 text-sm font-semibold text-foreground">
        This lens no longer exists
      </h3>
      <p className="m-0 max-w-sm text-sm wrap-anywhere text-muted-foreground">
        “{lensId}” may have been deleted. No memory was deleted with it.
      </p>
      <Button
        className="h-10"
        onClick={() => switchLens(null)}
        type="button"
        variant="outline"
      >
        Show all memories
      </Button>
    </div>
  );
}
