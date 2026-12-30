import { describe, expect, test } from "vitest";
import {
  INGEST_SAMPLE_CONVERSATION,
  inferSourceFromFileName,
  looksLikeConversationTranscript,
  parseIngestTags,
  summarizeIngestDraft,
} from "./ingest-preview";

describe("ingest-preview", () => {
  test("parseIngestTags splits commas/newlines, strips #, deduplicates case-insensitively, and caps at 20", () => {
    expect(
      parseIngestTags(" #cloudflare, Architecture\nCLOUDFLARE , , ops "),
    ).toEqual(["cloudflare", "Architecture", "ops"]);
    const many = Array.from({ length: 25 }, (_, i) => `tag-${i}`).join(", ");
    expect(parseIngestTags(many)).toHaveLength(20);
  });

  test("inferSourceFromFileName cleans paths, extensions, and punctuation", () => {
    expect(inferSourceFromFileName("docs/Q3 Architecture Notes.md")).toBe(
      "Q3-Architecture-Notes",
    );
    expect(inferSourceFromFileName("...md")).toBe("document");
  });

  test("looksLikeConversationTranscript distinguishes role-prefixed transcripts from prose", () => {
    expect(looksLikeConversationTranscript(INGEST_SAMPLE_CONVERSATION)).toBe(
      true,
    );
    expect(
      looksLikeConversationTranscript(
        "# Architecture\n\nPlain markdown prose.",
      ),
    ).toBe(false);
    expect(looksLikeConversationTranscript("   ")).toBe(false);
  });

  test("summarizeIngestDraft computes turns/roles for conversations and chunks/words for documents", () => {
    expect(summarizeIngestDraft("   ", "conversation")).toEqual({
      charCount: 0,
      estimatedChunks: 0,
      estimatedTokens: 0,
      roleCounts: [],
      turnCount: 0,
      wordCount: 0,
    });

    const conv = summarizeIngestDraft(
      INGEST_SAMPLE_CONVERSATION,
      "conversation",
    );
    expect(conv.turnCount).toBe(4);
    expect(conv.roleCounts).toEqual([
      ["user", 2],
      ["assistant", 2],
    ]);
    expect(conv.estimatedTokens).toBeGreaterThan(20);

    const doc = summarizeIngestDraft("word ".repeat(600), "document");
    expect(doc.wordCount).toBe(600);
    expect(doc.estimatedChunks).toBe(3);
    expect(doc.turnCount).toBe(0);
  });
});
