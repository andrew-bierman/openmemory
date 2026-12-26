import type { Lens } from "@openmemory/client";

export function lensLabel(lens: Pick<Lens, "id" | "name">): string {
  return lens.name?.trim() || lens.id;
}
