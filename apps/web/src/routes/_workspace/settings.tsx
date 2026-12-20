import { createFileRoute } from "@tanstack/react-router";
import { SettingsPage } from "../../features/settings/settings-page";

export const Route = createFileRoute("/_workspace/settings")({
  component: SettingsPage,
  head: () => ({ meta: [{ title: "Settings · OpenMemory" }] }),
  staticData: { title: "Settings" },
});
