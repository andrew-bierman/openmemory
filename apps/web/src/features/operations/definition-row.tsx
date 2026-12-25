import type { ReactNode } from "react";

export function DefinitionRow({
  label,
  value,
}: Readonly<{ label: string; value: ReactNode }>) {
  return (
    <div className="grid min-w-0 gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="m-0 min-w-0 break-words text-xs font-semibold leading-snug text-foreground">
        {value}
      </dd>
    </div>
  );
}
