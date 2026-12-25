import { describe, expect, it } from "vitest";
import {
  GEMINI_CATEGORIES,
  GEMINI_LIMITS,
  type GeminiItem,
} from "../src/gemini/contract";
import {
  formatGeminiMemoryText,
  parseGeminiMemoryText,
} from "../src/gemini/memory-text";

const parse = (...lines: string[]) => parseGeminiMemoryText(lines.join("\n"));
const items = (...lines: string[]) => parse(...lines).items;
const clean = (parsed: GeminiItem[]) => ({
  items: parsed,
  warnings: [],
  warningCount: 0,
});

describe("formatGeminiMemoryText", () => {
  it("writes non-empty sections in contract order", () => {
    const text = formatGeminiMemoryText([
      { category: "instructions", statement: "Use metric units." },
      {
        category: "demographics",
        statement: "The user's  name\nis Ada.",
        evidence: 'User said "call me Ada"',
        date: "2026-01-02",
      },
      {
        category: "demographics",
        statement: "The user lives in Oslo.",
        date: "2026-01-03",
      },
    ]);
    expect(text).toBe(
      [
        "Demographics Information",
        "The user's name is Ada.",
        '– Evidence: User said "call me Ada". Date: 2026-01-02.',
        "",
        "The user lives in Oslo.",
        "– Date: 2026-01-03.",
        "",
        "Instructions",
        "Use metric units.",
        "",
      ].join("\n"),
    );
  });

  it("returns an empty string when there is nothing to write", () => {
    expect(formatGeminiMemoryText([])).toBe("");
    expect(
      formatGeminiMemoryText([{ category: "events", statement: " \n " }]),
    ).toBe("");
  });

  it("escapes only what would be misread", () => {
    const text = formatGeminiMemoryText([
      { category: "events", statement: "Relationships" },
      { category: "events", statement: "The wedding date: 2026-06-01" },
    ]);
    expect(text).toContain("\n\\Relationships\n");
    expect(text).toContain("\nThe wedding date: 2026-06-01\n");
  });
});

describe("round trip", () => {
  const nasty = [
    "Relationships",
    "relationships:",
    "Relationships: None",
    "- Evidence: x. Date: 2026-01-01.",
    "Evidence: x",
    "Date: 2026-01-01",
    "Date: night is Friday",
    "1. Instructions",
    "1. Buy milk",
    "- bullet",
    "•bullet",
    "-",
    "---",
    "```",
    "``` ",
    "```json",
    "~~~",
    "**bold**",
    "**Bold Title**",
    "# Title",
    "Other Things:",
    "None",
    "[YYYY-MM-DD]",
    "\\",
    "\\ x",
    "\\\\server\\share",
    "Likes tea. Evidence: said so. Date: 2026-01-01.",
    "Likes tea (Evidence: said so)",
    "Likes tea. Date: 2026-01-01.",
    "Likes tea. Date: 2026-02-30.",
    "The wedding date: 2026-06-01",
    "Ends with dots...",
    "Really?",
    "Wow!",
    ".",
    "lower case line",
    "“curly” — and – dashes",
    "日本語のメモ。",
  ];

  it.each(nasty)("keeps %j as a statement and as evidence", (value) => {
    const text = value.trim();
    for (const extra of [{}, { date: "2026-01-02" }]) {
      const input: GeminiItem[] = [
        { category: "demographics", statement: text, ...extra },
        {
          category: "demographics",
          statement: "Next.",
          evidence: text,
          ...extra,
        },
        { category: "events", statement: text, evidence: text, ...extra },
      ];
      expect(parseGeminiMemoryText(formatGeminiMemoryText(input))).toEqual(
        clean(input),
      );
    }
  });

  it("holds for generated combinations and is stable", () => {
    const pieces = [
      ...nasty,
      "Date:",
      "Evidence:",
      "**Date:**",
      "Date: unknown",
      "2026-01-01",
      "a",
      ".",
      "(",
      ")",
      "*",
      "–",
      ";",
    ];
    let seed = 7;
    const random = (limit: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % limit;
    };
    const phrase = () =>
      Array.from(
        { length: 1 + random(4) },
        () => pieces[random(pieces.length)] ?? "",
      )
        .join(random(2) ? " " : "")
        .replace(/\s+/g, " ")
        .trim();
    for (let round = 0; round < 300; round += 1) {
      const input = GEMINI_CATEGORIES.flatMap(({ id }) =>
        Array.from({ length: random(4) }, (): GeminiItem => ({
          category: id,
          statement: phrase(),
          ...(random(3) ? { evidence: phrase() } : {}),
          ...(random(2) ? { date: "2024-02-29" } : {}),
        })),
      );
      const text = formatGeminiMemoryText(input);
      expect(parseGeminiMemoryText(text)).toEqual(clean(input));
      expect(formatGeminiMemoryText(input)).toBe(text);
    }
  });
});

describe("parseGeminiMemoryText", () => {
  it("handles a BOM, CRLF and a surrounding code fence", () => {
    expect(
      parseGeminiMemoryText(
        "\uFEFF```text\r\nRelationships\r\nAda has a brother.\r\n– Evidence: User said so. Date: [2026-01-02].\r\n```\r\n",
      ),
    ).toEqual(
      clean([
        {
          category: "relationships",
          statement: "Ada has a brother.",
          evidence: "User said so",
          date: "2026-01-02",
        },
      ]),
    );
    expect(items("\uFEFFInstructions", "Be brief.")).toHaveLength(1);
  });

  it.each([
    ["Demographics", "demographics"],
    ["1. Demographics Information", "demographics"],
    ["## 1) **Demographics Information:**", "demographics"],
    ["DEMOGRAPHIC INFORMATION:", "demographics"],
    ["**2. Interests and Preferences**", "preferences"],
    ["**Interests & Preferences**:", "preferences"],
    ["### Relationships ###", "relationships"],
    ["- **Relationships**", "relationships"],
    ["Dated Events, Projects and Plans", "events"],
    ["dated events, projects, & plans", "events"],
    ["__Instructions__", "instructions"],
  ] as const)("reads the heading %j", (heading, category) => {
    expect(parse(heading, "Something.")).toEqual(
      clean([{ category, statement: "Something." }]),
    );
  });

  it.each(["- ", "* ", "• ", "•", "– ", "1. ", "12) ", "  - "])(
    "strips the bullet %j",
    (bullet) => {
      expect(items("Instructions", `${bullet}Be brief.`)).toEqual([
        { category: "instructions", statement: "Be brief." },
      ]);
    },
  );

  it.each([
    ['- Evidence: User said "x". Date: 2026-01-02.', 'User said "x"'],
    ["– Evidence: User said “x”. Date: [2026-01-02].", "User said “x”"],
    ["— Evidence: User said 'x.' Date: 2026-01-02", "User said 'x.'"],
    ["* **Evidence:** User said x. **Date:** 2026-01-02", "User said x"],
    ["Evidence: User said x, date: 2026-01-02", "User said x"],
    ["  - evidence: User said x (Date: 2026-01-02)", "User said x"],
    [
      "Evidence: Met on Date: 2025-05-05. Date: 2026-01-02.",
      "Met on Date: 2025-05-05",
    ],
  ])("reads the evidence line %j", (line, evidence) => {
    expect(parse("Events", "- Statement.", line)).toEqual(
      clean([
        {
          category: "events",
          statement: "Statement.",
          evidence,
          date: "2026-01-02",
        },
      ]),
    );
  });

  it("reads evidence without a date and a date without evidence", () => {
    expect(
      items(
        "Events",
        "One.",
        "",
        "- Evidence: User said x.",
        "Two.",
        "- Date: 2026-01-02",
        "Three.",
        "- Evidence: The wedding date: 2026-06-01.",
        "Four.",
        "- Evidence: User said y. Date: March 2024.",
      ),
    ).toEqual([
      { category: "events", statement: "One.", evidence: "User said x" },
      { category: "events", statement: "Two.", date: "2026-01-02" },
      {
        category: "events",
        statement: "Three.",
        evidence: "The wedding date: 2026-06-01",
      },
      {
        category: "events",
        statement: "Four.",
        evidence: "User said y. Date: March 2024",
      },
    ]);
  });

  it.each([
    "- Likes tea. – Evidence: User said x. Date: 2026-01-02.",
    "Likes tea. Evidence: User said x. Date: [2026-01-02]",
    "Likes tea. (Evidence: User said x. Date: 2026-01-02.)",
    "Likes tea. **Evidence:** User said x. **Date:** 2026-01-02.",
  ])("reads evidence on the statement line: %j", (line) => {
    expect(parse("Interests", line)).toEqual(
      clean([
        {
          category: "preferences",
          statement: "Likes tea.",
          evidence: "User said x",
          date: "2026-01-02",
        },
      ]),
    );
  });

  it("joins evidence lines and keeps the latest date", () => {
    expect(
      items(
        "Interests",
        "Likes tea.",
        "- Evidence: a. Date: 2026-03-01.",
        "- Evidence: b. Date: 2026-01-01.",
      ),
    ).toEqual([
      {
        category: "preferences",
        statement: "Likes tea.",
        evidence: "a; b",
        date: "2026-03-01",
      },
    ]);
  });

  it("joins only indented continuation lines", () => {
    expect(
      items(
        "Interests",
        "- The user has been collecting vintage synthesizers",
        "  since they were in school.",
        "- Evidence: User said they have been collecting them",
        "  since school. Date: 2026-01-02.",
        "- The user likes",
        "  Paris in spring",
        "likes tea",
        "likes coffee",
        "Plays chess.",
        "reads a lot.",
      ),
    ).toEqual([
      {
        category: "preferences",
        statement:
          "The user has been collecting vintage synthesizers since they were in school.",
        evidence: "User said they have been collecting them since school",
        date: "2026-01-02",
      },
      ...[
        "The user likes Paris in spring",
        "likes tea",
        "likes coffee",
        "Plays chess.",
        "reads a lot.",
      ].map((statement) => ({ category: "preferences", statement })),
    ]);
  });

  it("drops placeholders without a warning", () => {
    expect(
      parse(
        "Demographics",
        "None",
        "- Evidence: N/A. Date: [YYYY-MM-DD].",
        "Interests: N/A",
        "Relationships",
        "- No information.",
        "Events",
        "[YYYY-MM-DD]",
        "Instructions",
        "Be brief.",
        "- Evidence: None. Date: [YYYY-MM-DD].",
      ),
    ).toEqual(clean([{ category: "instructions", statement: "Be brief." }]));
  });

  it("warns with line numbers and never quotes the text", () => {
    const result = parse(
      "Here is SECRET:",
      "more SECRET",
      "",
      "Demographics",
      "- Evidence: SECRET. Date: 2026-01-01.",
      "Name is Ada.",
      "- Evidence: SECRET. Date: 2026-02-30.",
      "## SECRET",
      "SECRET thing.",
      "- Evidence: SECRET.",
      "Instructions",
      "Be brief.",
    );
    expect(result.items).toEqual([
      {
        category: "demographics",
        statement: "Name is Ada.",
        evidence: "SECRET",
      },
      { category: "instructions", statement: "Be brief." },
    ]);
    expect(result.warnings.map(({ line }) => line)).toEqual([1, 5, 7, 8]);
    expect(result.warningCount).toBe(4);
    expect(JSON.stringify(result.warnings)).not.toContain("SECRET");
  });

  it("ignores chat after a fenced answer", () => {
    const result = parse(
      "```",
      "Instructions",
      "Be brief.",
      "```",
      "Bye!",
      "x",
    );
    expect(result.items).toHaveLength(1);
    expect(result.warnings.map(({ line }) => line)).toEqual([5]);
  });

  it("does not skip data after a sentence that ends in a colon", () => {
    expect(
      items("Instructions", "The user's rules are:", "- Be brief."),
    ).toHaveLength(2);
    expect(parse("Instructions", "Work Goals:", "- Ship.").warningCount).toBe(
      1,
    );
  });

  it("caps warnings but counts all of them", () => {
    const result = parse("Events", ...Array(80).fill("- Evidence: x."));
    expect(result.warnings).toHaveLength(GEMINI_LIMITS.maxWarnings);
    expect(result.warningCount).toBe(80);
  });
});

describe("hostile input", () => {
  // Quadratic behaviour on these sizes takes minutes, so the bound is loose.
  const budgetMs = 4_000;
  const timed = (run: () => void) => {
    const start = performance.now();
    run();
    expect(performance.now() - start).toBeLessThan(budgetMs);
  };

  it.each([
    " ",
    "*",
    "`",
    "#",
    "-",
    "- ",
    "\\",
    "1. ",
    ". Evidence",
    ". Evidence: ",
    " Date: ",
    "Date: 2026-01-01. ",
    "(",
    "**a",
    ".",
  ])("parses and formats a very long line of %j", (unit) => {
    const long = unit.repeat(Math.ceil(1_000_000 / unit.length));
    timed(() => {
      parse("Events", `${long}x`, `- Evidence: ${long}x`, long);
      formatGeminiMemoryText([
        { category: "events", statement: `${long}x`, evidence: `${long}x` },
      ]);
    });
  });

  it.each([
    "x",
    "- Evidence: x",
    "a wrapped line that is long enough to be continued",
    "```",
    "Relationships",
    "",
  ])("parses 200k lines of %j", (line) => {
    timed(() => {
      parse("Events", "Statement", `${line}\n`.repeat(200_000));
    });
  });
});

describe("parseGeminiMemoryText keeps memories apart and complete", () => {
  const statements = (text: string) =>
    parseGeminiMemoryText(text).items.map(({ statement }) => statement);

  it("keeps entries under an unknown sub-heading in the current section", () => {
    for (const heading of ["**Work History**", "Work History:"]) {
      const { items, warnings } = parseGeminiMemoryText(
        `Demographics\nLives in Oslo.\n${heading}\nWorked at Acme.`,
      );
      expect(items).toEqual([
        { category: "demographics", statement: "Lives in Oslo." },
        { category: "demographics", statement: "Worked at Acme." },
      ]);
      expect(warnings).toHaveLength(1);
    }
    expect(
      statements("## Demographics\n### Work History\nWorked at Acme."),
    ).toEqual(["Worked at Acme."]);
    expect(
      statements("## Demographics\nA.\n## Closing Notes\nChat text."),
    ).toEqual(["A."]);
  });

  it("never joins unindented lines", () => {
    const lines = [
      "The user works as a senior engineer at Google",
      "iPhone is their primary phone",
    ];
    expect(statements(`Demographics\n${lines.join("\n")}`)).toEqual(lines);
  });

  it("reads a quote that spans lines as one piece of evidence", () => {
    const { items } = parseGeminiMemoryText(
      'Preferences\nLikes tea.\n– Evidence: User said "I like\nTea and\nalso milk". Date: 2026-01-02.\nLikes milk.',
    );
    expect(items).toEqual([
      {
        category: "preferences",
        statement: "Likes tea.",
        evidence: 'User said "I like Tea and also milk"',
        date: "2026-01-02",
      },
      { category: "preferences", statement: "Likes milk." },
    ]);
  });

  it("an unmatched quote mark does not swallow later entries", () => {
    expect(
      statements(
        'Demographics\nIs tall.\n– Evidence: is 6\' 2" tall\nLikes "tea".\nLikes milk.',
      ),
    ).toEqual(["Is tall.", 'Likes "tea".', "Likes milk."]);
  });

  it("shortens long evidence with a warning", () => {
    const { items, warnings } = parseGeminiMemoryText(
      `Demographics\nA.\n– Evidence: ${"x".repeat(50_000)}`,
    );
    expect(items[0]?.evidence).toHaveLength(GEMINI_LIMITS.maxEvidenceChars);
    expect(warnings).toHaveLength(1);
  });
});
