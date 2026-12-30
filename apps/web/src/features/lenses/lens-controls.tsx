import type { Lens } from "@openmemory/client";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  InfoTooltip,
} from "@openmemory/ui";
import { Glasses, Pencil, Plus, Trash2 } from "lucide-react";
import {
  createContext,
  lazy,
  memo,
  type ReactNode,
  type RefObject,
  Suspense,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";
import { formatError } from "../../lib/format";
import { useWorkspace } from "../workspace/workspace-context";
import { lensLabel, summarizeLensRules } from "./lens-model";
import { EMPTY_LENSES, useActiveLens, useLensesQuery } from "./lens-queries";
import { useSwitchLens } from "./use-switch-lens";

const LensFormDialog = lazy(() =>
  import("./lens-dialogs").then((module) => ({
    default: module.LensFormDialog,
  })),
);
const DeleteLensDialog = lazy(() =>
  import("./lens-dialogs").then((module) => ({
    default: module.DeleteLensDialog,
  })),
);

type LensDialog =
  | { consolidated?: boolean; kind: "create" }
  | { kind: "edit"; lens: Lens }
  | { kind: "delete"; lens: Lens };

type LensDialogsValue = {
  menuRef: RefObject<HTMLButtonElement | null>;
  openDialog: (dialog: LensDialog) => void;
};

const LensDialogsContext = createContext<LensDialogsValue | null>(null);

export function useLensDialogs(): LensDialogsValue {
  const value = useContext(LensDialogsContext);
  if (!value) {
    throw new Error("useLensDialogs must be used inside LensDialogsProvider.");
  }
  return value;
}

/** Hosts the lens dialogs; their code loads on first open. */
export function LensDialogsProvider({
  children,
}: Readonly<{ children: ReactNode }>) {
  const [dialog, setDialog] = useState<LensDialog | null>(null);
  const menuRef = useRef<HTMLButtonElement | null>(null);
  const openerRef = useRef<Element | null>(null);
  const value = useMemo(
    () => ({
      menuRef,
      openDialog: (next: LensDialog) => {
        openerRef.current = document.activeElement;
        setDialog(next);
      },
    }),
    [],
  );
  // A menu item that opened the dialog is gone by the time it closes.
  const onCloseAutoFocus = useCallback((event: Event) => {
    event.preventDefault();
    const opener = openerRef.current;
    const target =
      opener instanceof HTMLElement && opener.isConnected
        ? opener
        : menuRef.current;
    target?.focus();
  }, []);
  const onOpenChange = useCallback((open: boolean) => {
    if (!open) {
      setDialog(null);
    }
  }, []);
  return (
    <LensDialogsContext.Provider value={value}>
      {children}
      {dialog ? (
        <Suspense fallback={null}>
          {dialog.kind === "delete" ? (
            <DeleteLensDialog
              lens={dialog.lens}
              onCloseAutoFocus={onCloseAutoFocus}
              onOpenChange={onOpenChange}
              open
            />
          ) : (
            <LensFormDialog
              consolidated={dialog.kind === "create" && dialog.consolidated}
              onCloseAutoFocus={onCloseAutoFocus}
              lens={dialog.kind === "edit" ? dialog.lens : undefined}
              onOpenChange={onOpenChange}
              open
            />
          )}
        </Suspense>
      ) : null}
    </LensDialogsContext.Provider>
  );
}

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
export const LensMenu = memo(function LensMenu() {
  const { canQueryTenant } = useWorkspace();
  const switchLens = useSwitchLens();
  const { menuRef, openDialog } = useLensDialogs();
  const lenses = useLensesQuery().data ?? EMPTY_LENSES;
  const { lens, lensId } = useActiveLens();
  if (!canQueryTenant) {
    return null;
  }
  const current = lens ? lensLabel(lens) : (lensId ?? "All memories");
  // A modal menu locks page scroll, which drops the sticky header, and this
  // menu with it, out of view on a scrolled page.
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          aria-label={`Lens: ${current}`}
          className="h-10 min-w-10 px-2.5 sm:h-8 sm:min-w-8"
          data-testid="lens-menu"
          ref={menuRef}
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
          onValueChange={(value) => void switchLens(value || null)}
          value={lensId ?? ALL_VALUE}
        >
          <DropdownMenuRadioItem value={ALL_VALUE}>
            All memories
          </DropdownMenuRadioItem>
          {lenses.map((item) => (
            <DropdownMenuRadioItem
              key={item.id}
              title={summarizeLensRules(item)}
              value={item.id}
            >
              <span className="truncate">{lensLabel(item)}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <LensListStatus />
        <DropdownMenuSeparator />
        {lens ? (
          <>
            <DropdownMenuItem
              onSelect={() => openDialog({ kind: "edit", lens })}
            >
              <Pencil aria-hidden="true" />
              Edit lens…
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => openDialog({ kind: "delete", lens })}
              variant="destructive"
            >
              <Trash2 aria-hidden="true" />
              Delete lens…
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        ) : null}
        <DropdownMenuItem onSelect={() => openDialog({ kind: "create" })}>
          <Plus aria-hidden="true" />
          New lens…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
});

/** Quiet strip under the header while a lens is active. */
export const LensBanner = memo(function LensBanner() {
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
        onClick={() => void switchLens(null)}
        size="sm"
        type="button"
        variant="ghost"
      >
        {missing ? "Show all memories" : "Exit"}
      </Button>
    </div>
  );
});

/** Marks a figure that a lens does not narrow. Empty without a lens. */
export const AllMemoriesNote = memo(function AllMemoriesNote() {
  return useWorkspace().lensId === null ? null : (
    <span className="text-xs font-medium text-muted-foreground">
      All memories
    </span>
  );
});

/** Stands in for a list while the URL names a lens that is gone. */
export const MissingLensNotice = memo(function MissingLensNotice() {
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
        onClick={() => void switchLens(null)}
        type="button"
        variant="outline"
      >
        Show all memories
      </Button>
    </div>
  );
});
