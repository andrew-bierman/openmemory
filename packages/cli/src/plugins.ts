import { printable } from "./ingest/errors";
import type {
  Api,
  CreatePluginInput,
  PluginCreatedRecord,
  PluginRecord,
  TestPluginInput,
  UpdatePluginInput,
} from "./ingest/index";
import { CliError } from "./types";

type Output = { data: unknown; text: string };

export const PLUGIN_ACTIONS = [
  "list",
  "create",
  "update",
  "delete",
  "test",
] as const;

export const PLUGIN_RUNTIMES = ["webhook", "dynamic_worker"] as const;

export const PLUGIN_HOOKS = ["on_remember", "on_recall", "on_dream"] as const;

function formatPluginRow(plugin: PluginRecord): string {
  const state = plugin.enabled ? "enabled" : "disabled";
  const target =
    plugin.runtime === "webhook"
      ? plugin.endpointUrl
        ? printable(plugin.endpointUrl, 120)
        : "(no endpoint)"
      : plugin.workerScript
        ? printable(plugin.workerScript, 80)
        : "(no script)";
  const meta = [
    plugin.runtime,
    state,
    `hooks=${plugin.hooks.join(",")}`,
    `${plugin.timeoutMs}ms`,
    plugin.secretHint && `secret=...${printable(plugin.secretHint, 8)}`,
    plugin.lastStatus && `last=${printable(plugin.lastStatus, 30)}`,
    plugin.failureCount > 0 && `failures=${plugin.failureCount}`,
  ]
    .filter(Boolean)
    .join(", ");
  const errLine = plugin.lastError
    ? `\n  last error: ${printable(plugin.lastError, 200)}`
    : "";
  return `[${printable(plugin.id, 200)}] ${printable(plugin.name, 80)} -> ${target}\n  (${meta})${errLine}`;
}

/** Runs `openmemory plugin [list]`: lists registered plugins and plan caps. */
export async function runPluginList(api: Api): Promise<Output> {
  const result = await api.listPlugins();
  if (result.plugins.length === 0) {
    const cap =
      typeof result.limit === "number" ? ` (0/${result.limit} used)` : "";
    return { data: result, text: `No plugins configured yet${cap}.` };
  }
  const lines = result.plugins.map(formatPluginRow);
  const footer: string[] = [];
  if (typeof result.limit === "number") {
    footer.push(`plugins: ${result.plugins.length}/${result.limit}`);
  }
  if (result.workerScriptPrefix) {
    footer.push(`worker prefix: ${printable(result.workerScriptPrefix, 40)}`);
  }
  if (footer.length > 0) {
    lines.push(`(${footer.join("; ")})`);
  }
  return { data: result, text: lines.join("\n") };
}

function formatSecretNotice(plugin: PluginCreatedRecord): string {
  return plugin.signingSecret
    ? `\nSigning secret (shown once): ${printable(plugin.signingSecret, 256)}`
    : "";
}

/** Runs `openmemory plugin create <name> ...`: registers a new plugin. */
export async function runPluginCreate(
  api: Api,
  input: CreatePluginInput,
): Promise<Output> {
  const created = await api.createPlugin(input);
  return {
    data: created,
    text: `Created plugin ${formatPluginRow(created)}${formatSecretNotice(created)}`,
  };
}

/** Runs `openmemory plugin update <id> ...`: updates a plugin configuration or secret. */
export async function runPluginUpdate(
  api: Api,
  pluginId: string,
  input: UpdatePluginInput,
): Promise<Output> {
  const updated = await api.updatePlugin(pluginId, input);
  if (updated === "missing") {
    throw new CliError(`No plugin ${printable(pluginId, 200)}.`);
  }
  return {
    data: updated,
    text: `Updated plugin ${formatPluginRow(updated)}${formatSecretNotice(updated)}`,
  };
}

/** Runs `openmemory plugin delete <id>`: deletes a plugin. */
export async function runPluginDelete(
  api: Api,
  pluginId: string,
): Promise<Output> {
  const status = await api.deletePlugin(pluginId);
  if (status === "missing") {
    throw new CliError(`No plugin ${printable(pluginId, 200)}.`);
  }
  return {
    data: { deleted: true, id: pluginId },
    text: `Deleted plugin ${printable(pluginId, 200)}.`,
  };
}

/** Runs `openmemory plugin test <id> [--hook <hook>]`: dry-run tests a plugin. */
export async function runPluginTest(
  api: Api,
  pluginId: string,
  input: TestPluginInput = {},
): Promise<Output> {
  const result = await api.testPlugin(pluginId, input);
  if (result === "missing") {
    throw new CliError(`No plugin ${printable(pluginId, 200)}.`);
  }
  const http =
    typeof result.httpStatus === "number" ? ` HTTP ${result.httpStatus}` : "";
  const trunc = result.truncated ? " [truncated]" : "";
  const lines = [
    `Plugin ${printable(result.pluginId, 200)} (${printable(result.hook, 30)}): ${result.ok ? "OK" : "FAILED"} [${printable(result.status, 30)}${http}, ${result.latencyMs}ms]${trunc}`,
  ];
  if (result.error) {
    lines.push(`  error: ${printable(result.error, 300)}`);
  }
  if (result.output !== null && result.output !== undefined) {
    lines.push(`  output: ${printable(JSON.stringify(result.output), 400)}`);
  }
  return { data: result, text: lines.join("\n") };
}
