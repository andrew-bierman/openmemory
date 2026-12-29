import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import { buildWebPageCsp, extractInlineScriptBodies } from "../src/web-csp";

function expectedHash(body: string): string {
  return `'sha256-${createHash("sha256").update(body).digest("base64")}'`;
}

describe("web SSR Content-Security-Policy", () => {
  test("extractInlineScriptBodies collects only non-empty inline script blocks", () => {
    const html = [
      '<script src="/theme-init.js"></script>',
      "<script>window.__A=1;</script>",
      '<script data-tsr-stream-part="">window.__B=2;</script>',
      '<script type="module" async src="/assets/index.js"></script>',
      "<script></script>",
    ].join("");
    expect(extractInlineScriptBodies(html)).toEqual([
      "window.__A=1;",
      "window.__B=2;",
    ]);
  });

  test("buildWebPageCsp hashes inline scripts without unsafe-inline or unsafe-eval", async () => {
    const inlineA = "self.$_TSR={h(){}};";
    const inlineB = "document.currentScript.remove();";
    const html = `<!doctype html><html><body><script src="/theme-init.js"></script><script data-tsr-stream-part="">${inlineA}</script><script>${inlineB}</script><script>${inlineB}</script></body></html>`;

    const csp = await buildWebPageCsp(html, "https://openmemory.app/");
    const directives = Object.fromEntries(
      csp.split(";").map((part) => {
        const trimmed = part.trim();
        const space = trimmed.indexOf(" ");
        return [trimmed.slice(0, space), trimmed.slice(space + 1)];
      }),
    );

    expect(directives["default-src"]).toBe("'self'");
    expect(directives["script-src"]).toBe(
      `'self' ${expectedHash(inlineA)} ${expectedHash(inlineB)}`,
    );
    expect(directives["script-src"]).not.toContain("unsafe-inline");
    expect(directives["script-src"]).not.toContain("unsafe-eval");
    expect(directives["style-src"]).toBe("'self' 'unsafe-inline'");
    expect(directives["img-src"]).toBe("'self' data: blob:");
    expect(directives["font-src"]).toBe("'self' data:");
    expect(directives["connect-src"]).toBe("'self' https:");
    expect(directives["worker-src"]).toBe("'self' blob:");
    expect(directives["object-src"]).toBe("'none'");
    expect(directives["frame-ancestors"]).toBe("'none'");
    expect(directives["base-uri"]).toBe("'self'");
    expect(directives["form-action"]).toBe("'self'");
  });

  test("buildWebPageCsp allows loopback connect-src only for loopback request origins", async () => {
    const localCsp = await buildWebPageCsp("", "http://127.0.0.1:54150/");
    expect(localCsp).toContain(
      "connect-src 'self' https: http://127.0.0.1:* http://localhost:*",
    );
    expect(localCsp).not.toContain("[::1]");

    const prodCsp = await buildWebPageCsp("", "https://openmemory.app/");
    expect(prodCsp).toContain("connect-src 'self' https:;");
    expect(prodCsp).not.toContain("127.0.0.1");
    expect(prodCsp).not.toContain("localhost");
  });

  test("buildWebPageCsp emits strict base CSP for static assets and HEAD responses", async () => {
    const baseCsp = await buildWebPageCsp("");
    expect(baseCsp).toContain("default-src 'self'");
    expect(baseCsp).toContain("script-src 'self';");
    expect(baseCsp).toContain("object-src 'none'");
    expect(baseCsp).toContain("form-action 'self'");
    expect(baseCsp).toContain("frame-ancestors 'none'");
    expect(baseCsp).not.toContain("unsafe-eval");
    expect(baseCsp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
  });
});
