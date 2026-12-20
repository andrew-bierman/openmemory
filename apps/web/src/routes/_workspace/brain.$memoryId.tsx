import { createFileRoute } from "@tanstack/react-router";

// The parent `/brain` route renders the map and reads `$memoryId` itself;
// this child only contributes the path param (and keeps the map mounted).
export const Route = createFileRoute("/_workspace/brain/$memoryId")({
  component: () => null,
  head: () => ({ meta: [{ title: "Memory · Brain · OpenMemory" }] }),
});
