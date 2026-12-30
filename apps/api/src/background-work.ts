const TEXT_ENCODER = new TextEncoder();
const HEX_BYTE_TABLE = Array.from({ length: 256 }, (_, byte) =>
  byte.toString(16).padStart(2, "0"),
);

// Legacy deliveries belong only to the initial generation, never a new tenant state.
export function parseWorkGeneration(value: unknown): number {
  if (value === undefined) return 0;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error("Invalid background work generation.");
  }
  return value;
}

export async function workflowInstanceId(
  kind: "extract" | "ingest",
  tenantId: string,
  resourceId: string,
  generation: number,
) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    TEXT_ENCODER.encode(
      JSON.stringify([tenantId, resourceId, parseWorkGeneration(generation)]),
    ),
  );
  let hex = "";
  for (const byte of new Uint8Array(digest)) {
    hex += HEX_BYTE_TABLE[byte];
  }
  return `${kind}-${hex}`;
}
