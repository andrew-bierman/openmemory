import { describe, expect, test } from "bun:test";
import { chatExportItems } from "./chat-exports";
import { documentItems, parseRecords } from "./items";

describe("ingest items linear splitText and BOM handling", () => {
  test("splits on paragraph, newline, word, and surrogate-safe boundaries identically", () => {
    const paragraphs =
      "Paragraph one text.\n\nParagraph two text.\n\nParagraph three text.";
    const parts = documentItems("notes.md", paragraphs, 28);
    expect(parts.map((part) => part.content)).toEqual([
      "Paragraph one text.\n\n",
      "Paragraph two text.\n\n",
      "Paragraph three text.",
    ]);
    expect(parts[0]?.title).toBe("notes.md (part 1)");
    expect(parts[2]?.title).toBe("notes.md (part 3)");

    const emojis = "😀".repeat(20);
    const emojiParts = documentItems("emoji.txt", emojis, 11);
    expect(emojiParts.every((part) => !/\p{Cs}/u.test(part.content))).toBe(
      true,
    );
    expect(emojiParts.map((part) => part.content).join("")).toBe(emojis);
  });

  test("parseRecords handles BOM-prefixed and plain JSONL cleanly", () => {
    const records = parseRecords(
      '\uFEFF{"content":"First","type":"fact"}\n{"content":"Second","tags":["ops"]}\n',
    );
    expect(records).toHaveLength(2);
    expect(records[0]?.content).toBe("First");
    expect(records[1]?.tags).toEqual(["ops"]);
  });

  test("chatExportItems collects multi-part ChatGPT and Claude transcripts", () => {
    const exported = chatExportItems(
      [
        {
          uuid: "conv-1",
          name: "Postgres setup",
          created_at: "2026-06-01T00:00:00.000Z",
          chat_messages: [
            {
              sender: "human",
              content: [{ type: "text", text: "How do we configure replicas?" }],
            },
            {
              sender: "assistant",
              content: [
                { type: "text", text: "Use streaming replication." },
                { type: "text", text: "Monitor lag closely." },
              ],
            },
          ],
        },
      ],
      "claude",
    );
    expect(exported.imported).toBe(1);
    expect(exported.items).toHaveLength(1);
    expect(exported.items[0]?.content).toContain("Monitor lag closely.");
  });
});
