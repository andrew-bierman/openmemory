import { describe, expect, test } from "vitest";
import { buildLoginHref, safeAvatarUrl, safeGitHubIssueUrl } from "./lib/urls";
import { escapeTooltipHtml } from "./brain-tooltip";

describe("escapeTooltipHtml", () => {
  test("escapes XSS payloads for force-graph float-tooltip innerHTML", () => {
    expect(escapeTooltipHtml("<img src=x onerror=alert(1)>")).toBe(
      "&lt;img src=x onerror=alert(1)&gt;",
    );
  });

  test("escapes all critical HTML entities", () => {
    expect(escapeTooltipHtml(`A & B < "C" > 'D'`)).toBe(
      "A &amp; B &lt; &quot;C&quot; &gt; &#39;D&#39;",
    );
  });

  test("preserves plain text unchanged", () => {
    expect(escapeTooltipHtml("FACT (semantic) — Durable Objects graph")).toBe(
      "FACT (semantic) — Durable Objects graph",
    );
  });
});

describe("buildLoginHref", () => {
  test("rejects javascript: and non-http(s) schemes and defaults safely to /login", () => {
    const scriptUrl = ["javascript", "alert(1)"].join(":");
    const upperScriptUrl = ["JAVASCRIPT", "alert(1)"].join(":");
    expect(buildLoginHref(scriptUrl)).toBe("/login");
    expect(buildLoginHref(upperScriptUrl, "/?view=admin")).toBe(
      "/login?redirect=%2F%3Fview%3Dadmin",
    );
    expect(buildLoginHref("data:text/html,<script>alert(1)</script>")).toBe(
      "/login",
    );
    expect(buildLoginHref("vbscript:msgbox(1)")).toBe("/login");
    expect(buildLoginHref("not a url")).toBe("/login");
    expect(buildLoginHref("https://user:pass@evil.example")).toBe("/login");
  });

  test("preserves valid http and https API origins and safe redirect paths", () => {
    expect(buildLoginHref("")).toBe("/login");
    expect(buildLoginHref("https://openmemory.example/", "/?view=admin")).toBe(
      "https://openmemory.example/login?redirect=%2F%3Fview%3Dadmin",
    );
    expect(buildLoginHref("http://127.0.0.1:54150")).toBe(
      "http://127.0.0.1:54150/login",
    );
    expect(buildLoginHref("https://openmemory.example", "//evil.com")).toBe(
      "https://openmemory.example/login",
    );
    expect(buildLoginHref("https://openmemory.example/api/?q=1#frag")).toBe(
      "https://openmemory.example/api/login",
    );
  });
});

describe("safeGitHubIssueUrl", () => {
  test("allows only an https github.com new-issue URL", () => {
    expect(
      safeGitHubIssueUrl("https://github.com/openmemory/openmemory/issues/new"),
    ).toBe("https://github.com/openmemory/openmemory/issues/new");
    expect(
      safeGitHubIssueUrl(
        "https://github.com/openmemory/openmemory/issues/new?title=Request+higher+usage+%2F+Pro+tier&body=Use+case%3A+",
      ),
    ).toBe(
      "https://github.com/openmemory/openmemory/issues/new?title=Request+higher+usage+%2F+Pro+tier&body=Use+case%3A+",
    );
  });

  test("rejects other hosts, schemes and credentials", () => {
    expect(
      safeGitHubIssueUrl("http://github.com/openmemory/openmemory/issues/new"),
    ).toBeUndefined();
    expect(
      safeGitHubIssueUrl(
        "https://github.com.example.com/openmemory/openmemory/issues/new",
      ),
    ).toBeUndefined();
    expect(
      safeGitHubIssueUrl(
        "https://user@github.com/openmemory/openmemory/issues/new",
      ),
    ).toBeUndefined();
    expect(
      safeGitHubIssueUrl(
        "https://user:pass@github.com/openmemory/openmemory/issues/new",
      ),
    ).toBeUndefined();
    expect(
      safeGitHubIssueUrl(["javascript", "alert(1)"].join(":")),
    ).toBeUndefined();
    expect(safeGitHubIssueUrl("not a url")).toBeUndefined();
    expect(safeGitHubIssueUrl(undefined)).toBeUndefined();
    expect(safeGitHubIssueUrl("")).toBeUndefined();
  });

  test("rejects any other github.com path", () => {
    for (const url of [
      "https://github.com/openmemory",
      "https://github.com/openmemory/openmemory",
      "https://github.com/openmemory/openmemory/issues",
      "https://github.com/openmemory/openmemory/issues/12",
      "https://github.com/openmemory/openmemory/pulls/new",
      "https://github.com/openmemory/openmemory/issues/new/extra",
      "https://github.com/openmemory/openmemory/issues/new/",
      "https://github.com/openmemory/.hidden/issues/new",
      "https://github.com/openmemory/openmemory/issues/new/../../login",
    ]) {
      expect(safeGitHubIssueUrl(url)).toBeUndefined();
    }
  });
});

describe("safeAvatarUrl", () => {
  test("only allows https URLs without credentials", () => {
    expect(
      safeAvatarUrl("https://avatars.githubusercontent.com/u/12345?v=4"),
    ).toBe("https://avatars.githubusercontent.com/u/12345?v=4");
    expect(safeAvatarUrl("http://example.com/avatar.png")).toBeUndefined();
    expect(safeAvatarUrl(["javascript", "alert(1)"].join(":"))).toBeUndefined();
    expect(
      safeAvatarUrl("https://user:pass@example.com/a.png"),
    ).toBeUndefined();
    expect(safeAvatarUrl(null)).toBeUndefined();
    expect(safeAvatarUrl(undefined)).toBeUndefined();
  });
});
