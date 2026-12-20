#!/usr/bin/env bun
/**
 * Fails when the sign-in sender's domain is not onboarded to Cloudflare Email
 * Sending, which makes every one-time code bounce at send time.
 *
 * Onboarding publishes a DKIM record at cf-bounce._domainkey.<domain>, so this
 * needs public DNS only and no Cloudflare credentials.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export function senderFromManifest(raw: string) {
  const from = /"EMAIL_FROM":\s*"([^"]+)"/.exec(raw)?.[1];
  if (!from) throw new Error("EMAIL_FROM is missing from the manifest");
  return from;
}

export async function checkSenderDomain(
  from: string,
  fetchImpl: Fetch = fetch,
) {
  const domain = from.split("@")[1];
  const name = `cf-bounce._domainkey.${domain}`;
  const response = await fetchImpl(
    `https://cloudflare-dns.com/dns-query?name=${name}&type=TXT`,
    {
      headers: { accept: "application/dns-json" },
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!response.ok) {
    throw new Error(`DNS lookup failed for ${name}: HTTP ${response.status}`);
  }
  const body = (await response.json()) as { Answer?: { data: string }[] };
  if (!body.Answer?.some((answer) => answer.data.includes("v=DKIM1"))) {
    throw new Error(
      `${domain} is not onboarded to Cloudflare Email Sending, so sign-in codes from ${from} will be rejected.\n` +
        `Onboard it under Email Service > Email Sending, or run: wrangler email sending enable ${domain}`,
    );
  }
}

if (import.meta.main) {
  const manifest = resolve(import.meta.dirname, "../wrangler.jsonc");
  try {
    const from = senderFromManifest(readFileSync(manifest, "utf8"));
    await checkSenderDomain(from);
    console.log(`Sign-in sender ${from} is on an Email Sending domain.`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
