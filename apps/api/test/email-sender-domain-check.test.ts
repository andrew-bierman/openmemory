import { describe, expect, test } from "vitest";
import {
  checkSenderDomain,
  senderFromManifest,
} from "../../../scripts/check-email-sender-domain";

function dns(records: Record<string, string>) {
  return async (url: string) => {
    const name = new URL(url).searchParams.get("name") ?? "";
    const data = records[name];
    return new Response(
      JSON.stringify(data ? { Answer: [{ data }] } : { Status: 3 }),
    );
  };
}

const onboarded = {
  "cf-bounce._domainkey.mail.example.com": '"v=DKIM1; h=sha256; k=rsa; p=AB"',
};

describe("sign-in sender domain check", () => {
  test("accepts a domain onboarded to Email Sending", async () => {
    await expect(
      checkSenderDomain("login@mail.example.com", dns(onboarded)),
    ).resolves.toBeUndefined();
  });

  test("names the sender when only a subdomain is onboarded", async () => {
    await expect(
      checkSenderDomain("login@example.com", dns(onboarded)),
    ).rejects.toThrow(/example\.com is not onboarded.*login@example\.com/s);
  });

  test("fails closed when DNS cannot be read", async () => {
    await expect(
      checkSenderDomain(
        "login@mail.example.com",
        async () => new Response("", { status: 500 }),
      ),
    ).rejects.toThrow(/DNS lookup failed/);
  });

  test("reads the sender from a manifest", () => {
    expect(senderFromManifest('{ "EMAIL_FROM": "a@b.com" }')).toBe("a@b.com");
    expect(() => senderFromManifest("{}")).toThrow(/EMAIL_FROM/);
  });
});
