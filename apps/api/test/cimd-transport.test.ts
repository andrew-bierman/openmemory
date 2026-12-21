import { describe, expect, test } from "vitest";
import { createWorkersCimdFetch, refuseCimdTarget } from "../src/cimd";

describe("refuseCimdTarget", () => {
  const allowed = [
    "https://client.example.com/oauth/metadata.json",
    "https://client.example.com/",
    "https://8.8.8.8/metadata.json",
    "https://[2606:4700:4700::1111]/metadata.json",
  ];
  test.each(allowed)("allows %s", (url) => {
    expect(refuseCimdTarget(url)).toBeUndefined();
  });

  const refused = [
    // Scheme, credentials, port.
    "http://client.example.com/metadata.json",
    "ftp://client.example.com/metadata.json",
    "https://user:secret@client.example.com/metadata.json",
    "https://client.example.com:8443/metadata.json",
    "not a url",
    // Loopback, in every spelling the URL parser folds to 127.0.0.1.
    "https://localhost/m",
    "https://localhost./m",
    "https://app.localhost/m",
    "https://127.0.0.1/m",
    "https://127.1/m",
    "https://127.255.255.254/m",
    "https://2130706433/m",
    "https://0x7f000001/m",
    "https://0x7f.0x0.0x0.0x1/m",
    "https://0177.0.0.1/m",
    "https://017700000001/m",
    "https://127.0.0.1./m",
    "https://[::1]/m",
    "https://[0:0:0:0:0:0:0:1]/m",
    "https://[::ffff:127.0.0.1]/m",
    "https://[::ffff:7f00:1]/m",
    "https://0.0.0.0/m",
    "https://0/m",
    "https://[::]/m",
    // RFC 1918, including the 172.16/12 edges.
    "https://10.0.0.1/m",
    "https://10.255.255.255/m",
    "https://172.16.0.1/m",
    "https://172.31.255.255/m",
    "https://192.168.1.1/m",
    "https://167772161/m",
    "https://0xa000001/m",
    "https://012.0.0.1/m",
    "https://[::ffff:10.0.0.1]/m",
    "https://[::ffff:a00:1]/m",
    "https://[::ffff:192.168.0.1]/m",
    // Link-local and cloud metadata.
    "https://169.254.169.254/latest/meta-data/",
    "https://2852039166/latest/meta-data/",
    "https://0xa9fea9fe/latest/meta-data/",
    "https://[::ffff:169.254.169.254]/latest/meta-data/",
    "https://[::ffff:a9fe:a9fe]/latest/meta-data/",
    "https://[fe80::1]/m",
    "https://[febf::1]/m",
    "https://metadata.google.internal/computeMetadata/v1/",
    // Unique local.
    "https://[fc00::1]/m",
    "https://[fd12:3456:789a::1]/m",
    // Other non-public ranges and private names.
    "https://100.64.0.1/m",
    "https://224.0.0.1/m",
    "https://255.255.255.255/m",
    "https://intranet/m",
    "https://printer.local/m",
    "https://db.internal/m",
    "https://router.home.arpa/m",
  ];
  test.each(refused)("refuses %s", (url) => {
    expect(refuseCimdTarget(url)).toBeTypeOf("string");
  });
});

describe("createWorkersCimdFetch", () => {
  function recorder(respond: () => Response | Promise<Response>) {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      return respond();
    }) as typeof fetch;
    return { calls, transport: createWorkersCimdFetch(fetchImpl) };
  }

  test("fetches a public https URL without following redirects", async () => {
    const { calls, transport } = recorder(
      () =>
        new Response("{}", { headers: { "content-type": "application/json" } }),
    );
    const response = await transport("https://client.example.com/m.json", {
      headers: { accept: "application/json" },
    });
    expect(response.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://client.example.com/m.json");
    expect(calls[0]?.init?.redirect).toBe("manual");
    expect(calls[0]?.init?.method).toBe("GET");
  });

  test("never calls the network for a refused target", async () => {
    const { calls, transport } = recorder(() => new Response("{}"));
    for (const url of [
      "http://client.example.com/m.json",
      "https://127.0.0.1/m.json",
      "https://2130706433/m.json",
      "https://[::ffff:7f00:1]/m.json",
      "https://169.254.169.254/latest/meta-data/",
      "https://client.example.com:8443/m.json",
    ])
      await expect(transport(url)).rejects.toMatchObject({
        code: "ERR_CIMD_TARGET",
      });
    expect(calls).toHaveLength(0);
  });

  test("refuses methods that can change state", async () => {
    const { calls, transport } = recorder(() => new Response("{}"));
    await expect(
      transport("https://client.example.com/m.json", { method: "POST" }),
    ).rejects.toMatchObject({ code: "ERR_CIMD_METHOD" });
    expect(calls).toHaveLength(0);
  });

  test.each([301, 302, 303, 307, 308])(
    "refuses a %i redirect",
    async (status) => {
      const { transport } = recorder(
        () =>
          new Response(null, {
            status,
            headers: { location: "https://169.254.169.254/latest/meta-data/" },
          }),
      );
      await expect(
        transport("https://client.example.com/m.json"),
      ).rejects.toMatchObject({ code: "ERR_CIMD_REDIRECT" });
    },
  );
});
