import {
  hasSecret,
  oneLine,
  REMOVED,
  removeSecretLines,
  safeText,
} from "../backfill/secrets";
import type { SourceItem } from "../types";
import { documentItems, isObject } from "./items";

/** What both ChatGPT and Claude call the chat history in a data export. */
export const CHAT_EXPORT_FILE = "conversations.json";
/** Far above a real history. Keeps a broken file from queueing endless uploads. */
export const MAX_CHAT_CONVERSATIONS = 20_000;

export type ChatProvider = "chatgpt" | "claude";
export const CHAT_PROVIDER_NAMES: Record<ChatProvider, string> = {
  chatgpt: "ChatGPT",
  claude: "Claude",
};

export type ChatExport = {
  items: SourceItem[];
  /** Conversations that became at least one item. */
  imported: number;
  /** Malformed, or without any text from the person. */
  skipped: number;
  /** Beyond the limit, so not looked at. */
  overLimit: number;
  /** Passages left out because they may hold a secret. */
  redacted: number;
};

type Message = { role: "User" | "Assistant"; text: string };
type Conversation = {
  id?: string;
  title?: string;
  startedAt?: string;
  messages: Message[];
};
type Json = Record<string, unknown>;

/** Recognizes an export by the shape of its conversations, not by its name. */
export function detectChatExport(value: unknown): ChatProvider | undefined {
  if (!Array.isArray(value)) return undefined;
  for (const entry of value) {
    if (!isObject(entry)) continue;
    if (isObject(entry.mapping)) return "chatgpt";
    if (Array.isArray(entry.chat_messages)) return "claude";
  }
  return undefined;
}

const nonEmpty = (value: unknown) =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

/** Undefined for anything that is not a time, which `toISOString` throws on. */
function isoTime(value: unknown) {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  // ChatGPT writes seconds since 1970, Claude an ISO string.
  const time = new Date(typeof value === "number" ? value * 1000 : value);
  return Number.isNaN(time.getTime()) ? undefined : time.toISOString();
}

/**
 * Editing a prompt or regenerating a reply leaves the old branch in the
 * mapping. `current_node` is the end of the branch the person last saw.
 */
function chatgptNodes(conversation: Json): Json[] {
  const mapping = conversation.mapping as Json;
  const branch: Json[] = [];
  const visited = new Set<string>();
  let id = conversation.current_node;
  while (typeof id === "string" && !visited.has(id)) {
    visited.add(id);
    const node = mapping[id];
    if (!isObject(node)) break;
    branch.push(node);
    id = node.parent;
  }
  if (branch.length) return branch.reverse();

  const time = (node: Json) =>
    isObject(node.message) && typeof node.message.create_time === "number"
      ? node.message.create_time
      : 0;
  return Object.values(mapping)
    .filter(isObject)
    .sort((a, b) => time(a) - time(b));
}

function chatgptMessage(node: Json): Message | undefined {
  const { message } = node;
  if (!isObject(message) || !isObject(message.content)) return undefined;
  const role = isObject(message.author) ? message.author.role : undefined;
  if (role !== "user" && role !== "assistant") return undefined;
  // Addressed to a tool, or injected by the app: not part of what was said.
  if (typeof message.recipient === "string" && message.recipient !== "all")
    return undefined;
  if (
    isObject(message.metadata) &&
    message.metadata.is_visually_hidden_from_conversation === true
  )
    return undefined;
  const { content_type: type, parts } = message.content;
  if (type !== "text" && type !== "multimodal_text") return undefined;
  if (!Array.isArray(parts)) return undefined;
  const collected: string[] = [];
  for (const part of parts) {
    // A spoken message is an object that carries its transcription.
    const candidate =
      isObject(part) && part.content_type === "audio_transcription"
        ? part.text
        : part;
    if (nonEmpty(candidate)) {
      collected.push(String(candidate));
    }
  }
  const text = collected.join("\n\n");
  return { role: role === "user" ? "User" : "Assistant", text };
}

function chatgptConversation(entry: Json): Conversation | undefined {
  if (!isObject(entry.mapping)) return undefined;
  const messages: Message[] = [];
  for (const node of chatgptNodes(entry)) {
    const message = chatgptMessage(node);
    if (message !== undefined) messages.push(message);
  }
  return {
    id: nonEmpty(entry.conversation_id) ?? nonEmpty(entry.id),
    title: nonEmpty(entry.title),
    startedAt: isoTime(entry.create_time),
    messages,
  };
}

function claudeMessage(value: unknown): Message | undefined {
  if (!isObject(value)) return undefined;
  const { sender, content } = value;
  if (sender !== "human" && sender !== "assistant") return undefined;
  const blocks: string[] = [];
  if (Array.isArray(content)) {
    for (const block of content) {
      if (isObject(block) && block.type === "text") {
        const text = nonEmpty(block.text);
        if (text !== undefined) blocks.push(text);
      }
    }
  }
  return {
    role: sender === "human" ? "User" : "Assistant",
    // `text` flattens the blocks and puts placeholders where tools ran.
    text: blocks.length ? blocks.join("\n\n") : (nonEmpty(value.text) ?? ""),
  };
}

function claudeConversation(entry: Json): Conversation | undefined {
  if (!Array.isArray(entry.chat_messages)) return undefined;
  const messages: Message[] = [];
  for (const raw of entry.chat_messages) {
    const message = claudeMessage(raw);
    if (message !== undefined) messages.push(message);
  }
  return {
    id: nonEmpty(entry.uuid),
    title: nonEmpty(entry.name),
    startedAt: isoTime(entry.created_at),
    messages,
  };
}

/** Takes out what may be a secret, inside a message and across two of them. */
function redactMessages(messages: Message[]) {
  const safe: Message[] = [];
  let redacted = 0;
  for (const { role, text } of messages) {
    const result = removeSecretLines(text) ?? { text: REMOVED, removed: 1 };
    redacted += result.removed;
    let kept = result.text.trim();
    if (!kept) continue;
    // "My password:" and the message after it each look harmless on their own.
    const previous = safe.at(-1);
    if (previous && hasSecret(`${previous.text}\n${kept}`)) {
      kept = REMOVED;
      redacted++;
    }
    safe.push({ role, text: kept });
  }
  return { messages: safe, redacted };
}

/**
 * Turns every conversation of an export into a transcript, split like any other
 * long document. One bad conversation is counted and skipped, never fatal.
 */
export function chatExportItems(
  value: unknown,
  provider: ChatProvider,
  limit = MAX_CHAT_CONVERSATIONS,
): ChatExport {
  const entries = Array.isArray(value) ? value : [];
  const result: ChatExport = {
    items: [],
    imported: 0,
    skipped: 0,
    overLimit: Math.max(0, entries.length - limit),
    redacted: 0,
  };
  const read =
    provider === "chatgpt" ? chatgptConversation : claudeConversation;
  const count = Math.min(entries.length, limit);
  for (let index = 0; index < count; index += 1) {
    const entry = entries[index];
    const conversation = isObject(entry) ? read(entry) : undefined;
    const { messages, redacted } = redactMessages(conversation?.messages ?? []);
    const asked = messages.some(
      ({ role, text }) =>
        role === "User" &&
        (text.includes(REMOVED) ? text.replaceAll(REMOVED, "").trim() : text),
    );
    if (!conversation || !asked) {
      result.skipped++;
      continue;
    }
    result.imported++;
    result.redacted += redacted;

    const { id, startedAt } = conversation;
    const title =
      oneLine(safeText(conversation.title ?? "") ?? "") ||
      `Untitled ${CHAT_PROVIDER_NAMES[provider]} conversation`;
    const transcript = messages
      .map(({ role, text }) => `${role}: ${text}`)
      .join("\n\n");
    for (const [index, part] of documentItems(title, transcript).entries()) {
      result.items.push({
        ...part,
        tags: [`${provider}-export`],
        metadata: {
          provider,
          conversationId: id,
          startedAt,
          messageCount: messages.length,
        },
        // Without an id the ledger falls back to the title and content.
        identity: id && `${provider}:${id}:${index + 1}`,
      });
    }
  }
  return result;
}
