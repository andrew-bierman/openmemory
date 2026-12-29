import { describe, expect, test } from "bun:test";
import { REMOVED } from "../backfill/secrets";
import { chatExportItems, detectChatExport } from "./chat-exports";
import { itemKey, MAX_SOURCE_CHARS } from "./items";

type Node = {
  role?: string;
  parts?: unknown[];
  type?: string;
  parent?: string;
  at?: number;
  message?: Record<string, unknown>;
};

/** One entry of a ChatGPT conversations.json. */
function chatgpt(
  nodes: Record<string, Node>,
  extra: Record<string, unknown> = {},
) {
  return {
    title: "Trip",
    create_time: 1_767_225_600,
    conversation_id: "c1",
    mapping: Object.fromEntries(
      Object.entries(nodes).map(([id, node]) => [
        id,
        {
          id,
          parent: node.parent ?? null,
          message: node.role
            ? {
                author: { role: node.role },
                content: {
                  content_type: node.type ?? "text",
                  parts: node.parts,
                },
                create_time: node.at ?? null,
                ...node.message,
              }
            : null,
        },
      ]),
    ),
    ...extra,
  };
}

/** One entry of a Claude conversations.json. */
const claude = (
  messages: unknown[],
  extra: Record<string, unknown> = {},
): Record<string, unknown> => ({
  uuid: "u1",
  name: "Garden",
  created_at: "2026-01-01T00:00:00.000000Z",
  chat_messages: messages,
  ...extra,
});
const said = (sender: string, text: string) => ({
  sender,
  text,
  content: [{ type: "text", text }],
});

describe("detectChatExport", () => {
  test("tells the providers apart by shape", () => {
    expect(detectChatExport([chatgpt({})])).toBe("chatgpt");
    expect(detectChatExport([claude([])])).toBe("claude");
    // One damaged entry does not hide what the file is.
    expect(detectChatExport([null, "x", claude([])])).toBe("claude");
  });

  test.each([
    [null],
    ["text"],
    [{}],
    [[]],
    [[1, null, { title: "x" }]],
    [{ mapping: {} }],
    [[{ mapping: [] }, { chat_messages: {} }]],
  ])("does not recognize other JSON: %#", (value) => {
    expect(detectChatExport(value)).toBeUndefined();
  });
});

describe("ChatGPT exports", () => {
  test("follows current_node and leaves other branches out", () => {
    const entry = chatgpt(
      {
        root: {},
        system: { role: "system", parts: ["be nice"], parent: "root" },
        ask: { role: "user", parts: ["Where to?"], parent: "system" },
        old: { role: "assistant", parts: ["Paris"], parent: "ask" },
        new: { role: "assistant", parts: ["Rome"], parent: "ask" },
        thanks: { role: "user", parts: ["Thanks"], parent: "new" },
      },
      { current_node: "thanks" },
    );
    expect(chatExportItems([entry], "chatgpt")).toEqual({
      items: [
        {
          kind: "source",
          title: "Trip",
          content: "User: Where to?\n\nAssistant: Rome\n\nUser: Thanks",
          tags: ["chatgpt-export"],
          metadata: {
            provider: "chatgpt",
            conversationId: "c1",
            startedAt: "2026-01-01T00:00:00.000Z",
            messageCount: 3,
          },
          identity: "chatgpt:c1:1",
        },
      ],
      imported: 1,
      skipped: 0,
      overLimit: 0,
      redacted: 0,
    });
  });

  test.each([[undefined], ["gone"]])(
    "orders by time when current_node is %p",
    (current_node) => {
      const entry = chatgpt(
        {
          b: { role: "assistant", parts: ["second"], at: 2 },
          c: { role: "user", parts: ["third"], at: 3 },
          a: { role: "user", parts: ["first"], at: 1 },
        },
        { current_node },
      );
      expect(chatExportItems([entry], "chatgpt").items[0]?.content).toBe(
        "User: first\n\nAssistant: second\n\nUser: third",
      );
    },
  );

  test("a parent cycle ends", () => {
    const entry = chatgpt(
      {
        a: { role: "user", parts: ["one"], parent: "b" },
        b: { role: "assistant", parts: ["two"], parent: "a" },
      },
      { current_node: "b" },
    );
    expect(chatExportItems([entry], "chatgpt").items[0]?.content).toBe(
      "User: one\n\nAssistant: two",
    );
  });

  test("keeps text and spoken parts only", () => {
    const entry = chatgpt(
      {
        photo: {
          role: "user",
          type: "multimodal_text",
          parts: [
            { content_type: "image_asset_pointer", asset_pointer: "file://x" },
            { content_type: "audio_transcription", text: "spoken" },
            "What is this?",
            " ",
          ],
        },
        code: {
          role: "assistant",
          type: "code",
          parts: ["search()"],
          parent: "photo",
        },
        call: {
          role: "assistant",
          parts: ["{}"],
          parent: "code",
          message: { recipient: "browser" },
        },
        tool: { role: "tool", parts: ["result"], parent: "call" },
        hidden: {
          role: "user",
          parts: ["injected"],
          parent: "tool",
          message: { metadata: { is_visually_hidden_from_conversation: true } },
        },
        answer: {
          role: "assistant",
          parts: ["A cat."],
          parent: "hidden",
          message: { recipient: "all" },
        },
      },
      { current_node: "answer" },
    );
    const [item] = chatExportItems([entry], "chatgpt").items;
    expect(item?.content).toBe(
      "User: spoken\n\nWhat is this?\n\nAssistant: A cat.",
    );
    expect(item?.metadata?.messageCount).toBe(2);
  });

  test("uses id when there is no conversation_id", () => {
    const entry = chatgpt(
      { a: { role: "user", parts: ["hi"] } },
      { conversation_id: undefined, id: "c2" },
    );
    expect(chatExportItems([entry], "chatgpt").items[0]?.identity).toBe(
      "chatgpt:c2:1",
    );
  });
});

describe("Claude exports", () => {
  test("renders text blocks and falls back to text", () => {
    const entry = claude([
      { sender: "human", text: "When do I plant?", content: [] },
      {
        sender: "assistant",
        text: "This block is not supported.\nIn May.",
        content: [
          { type: "tool_use", name: "search", input: {} },
          { type: "text", text: "Let me look." },
          { type: "text", text: "In May." },
        ],
      },
      { sender: "assistant", text: "", content: [] },
      { sender: "system", text: "internal" },
    ]);
    expect(chatExportItems([entry], "claude").items).toEqual([
      {
        kind: "source",
        title: "Garden",
        content: "User: When do I plant?\n\nAssistant: Let me look.\n\nIn May.",
        tags: ["claude-export"],
        metadata: {
          provider: "claude",
          conversationId: "u1",
          startedAt: "2026-01-01T00:00:00.000Z",
          messageCount: 2,
        },
        identity: "claude:u1:1",
      },
    ]);
  });

  test("names an untitled conversation and drops an unusable date", () => {
    const entry = claude([said("human", "hi")], {
      name: "",
      created_at: "someday",
    });
    const [item] = chatExportItems([entry], "claude").items;
    expect(item?.title).toBe("Untitled Claude conversation");
    expect(item?.metadata?.startedAt).toBeUndefined();
  });
});

describe("chatExportItems", () => {
  test("removes a secret and masks an email, and keeps the rest", () => {
    const result = chatExportItems(
      [
        claude([
          said("human", "password: hunter2\nPlease rotate it."),
          said("assistant", "Done. I told ann@example.com."),
        ]),
      ],
      "claude",
    );
    expect(result.items[0]?.content).toBe(
      `User: ${REMOVED}\nPlease rotate it.\n\nAssistant: Done. I told [email].`,
    );
    expect(result.redacted).toBe(1);
  });

  test("removes a secret that only shows across two messages", () => {
    const { items, redacted } = chatExportItems(
      [
        claude([
          said("human", "Here is the staging password:"),
          said("human", "hunter2"),
        ]),
      ],
      "claude",
    );
    expect(items[0]?.content).not.toContain("hunter2");
    expect(redacted).toBe(1);
  });

  test("does not upload a title that holds a secret", () => {
    const { items } = chatExportItems(
      [claude([said("human", "hi")], { name: "password: hunter2" })],
      "claude",
    );
    expect(items[0]?.title).toBe("Untitled Claude conversation");
  });

  test("splits a long conversation into parts with their own identity", () => {
    const paragraph = "word ".repeat(1_000).trim();
    const entry = claude(
      Array.from({ length: 20 }, (_, index) =>
        said(index % 2 ? "assistant" : "human", paragraph),
      ),
    );
    const { items, imported } = chatExportItems([entry], "claude");
    expect(imported).toBe(1);
    expect(items.length).toBeGreaterThan(1);
    expect(items.every((item) => item.content.length <= MAX_SOURCE_CHARS)).toBe(
      true,
    );
    expect(items.map((item) => item.identity)).toEqual(
      items.map((_, index) => `claude:u1:${index + 1}`),
    );
    expect(items[1]?.title).toBe("Garden (part 2)");
    expect(new Set(items.map(itemKey)).size).toBe(items.length);
  });

  test("a renamed conversation keeps its ledger key", () => {
    const key = (name: string) =>
      chatExportItems([claude([said("human", "hi")], { name })], "claude")
        .items.map(itemKey)
        .join(",");
    expect(key("Before")).toBe(key("After"));
  });

  test("without an id the ledger key comes from the title and content", () => {
    const key = (text: string) => {
      const { items } = chatExportItems(
        [claude([said("human", text)], { uuid: undefined })],
        "claude",
      );
      expect(items[0]?.identity).toBeUndefined();
      return items.map(itemKey).join(",");
    };
    expect(key("hi")).toBe(key("hi"));
    expect(key("hi")).not.toBe(key("hello"));
  });

  test("skips malformed and empty conversations", () => {
    const { items, imported, skipped } = chatExportItems(
      [
        null,
        "text",
        {},
        claude([]),
        claude([null, 1, { sender: "human", text: 5, content: [null, {}] }]),
        claude([said("assistant", "Hello, how can I help?")]),
        claude([said("human", "password: hunter2")]),
        claude([said("human", "hi")], { uuid: "good" }),
      ],
      "claude",
    );
    expect(items.map((item) => item.identity)).toEqual(["claude:good:1"]);
    expect({ imported, skipped }).toEqual({ imported: 1, skipped: 7 });

    const broken = chatExportItems(
      [
        { mapping: { a: null, b: { message: "x" }, c: { message: {} } } },
        chatgpt({ a: { role: "user", parts: [] } }),
        chatgpt({ a: { role: "user" } }),
      ],
      "chatgpt",
    );
    expect(broken).toMatchObject({ items: [], imported: 0, skipped: 3 });
  });

  test("stops at the limit and counts the rest", () => {
    const entries = ["a", "b", "c"].map((uuid) =>
      claude([said("human", "hi")], { uuid }),
    );
    expect(chatExportItems(entries, "claude", 2)).toMatchObject({
      imported: 2,
      skipped: 0,
      overLimit: 1,
    });
  });
});
