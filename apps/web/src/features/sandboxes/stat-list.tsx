import type { ReactNode } from "react";

/** Compact number tiles for previews (restore, promote). */
export function StatList({
  label,
  stats,
}: Readonly<{
  label: string;
  stats: ReadonlyArray<readonly [string, ReactNode]>;
}>) {
  return (
    <ul
      aria-label={label}
      className={
        stats.length === 4
          ? "m-0 grid list-none grid-cols-2 gap-2 p-0 sm:grid-cols-4"
          : "m-0 grid list-none grid-cols-3 gap-2 p-0"
      }
    >
      {stats.map(([name, value]) => (
        <li
          className="grid gap-0.5 rounded-md border border-border bg-muted/40 p-2.5"
          key={name}
        >
          <span className="text-[11px] font-medium text-muted-foreground">
            {name}
          </span>
          <strong className="text-base font-semibold text-foreground tabular-nums">
            {value}
          </strong>
        </li>
      ))}
    </ul>
  );
}
