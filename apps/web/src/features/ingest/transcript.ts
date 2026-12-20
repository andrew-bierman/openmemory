import type { ConversationMessageInput } from "@openmemory/client";

function parseConversationLine(line: string): ConversationMessageInput {
  const match = /^(system|developer|user|assistant|tool)\s*:\s*(.+)$/i.exec(
    line,
  );
  if (!match) {
    return { role: "user", content: line };
  }
  return {
    role: match[1].toLowerCase() as ConversationMessageInput["role"],
    content: match[2].trim(),
  };
}

export function parseConversationTranscript(
  value: string,
): ConversationMessageInput[] {
  const messages = value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map(parseConversationLine);
  return messages.length > 0
    ? messages
    : [{ role: "user", content: value.trim() }];
}
