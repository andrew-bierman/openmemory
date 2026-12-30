// Bound request bytes before JSON parsing, including chunked bodies without a
// Content-Length header. OAuth client metadata should comfortably fit in 64 KiB.
export const MAX_OAUTH_CLIENT_BODY_BYTES = 64 * 1024;
const SINGLE_CHUNK_DECODER = new TextDecoder();

type OAuthClientRequestResult =
  | { input: unknown }
  | {
      status: 400 | 413 | 415;
      body: {
        error: "invalid_json" | "payload_too_large" | "unsupported_media_type";
      };
    };

function isJsonContentType(header: string | null): boolean {
  if (!header) return false;
  if (header === "application/json") return true;
  const semi = header.indexOf(";");
  const mediaType = (semi === -1 ? header : header.slice(0, semi)).trim();
  return mediaType === "application/json" || mediaType.toLowerCase() === "application/json";
}

export async function readOAuthClientRequest(
  request: Request,
): Promise<OAuthClientRequestResult> {
  if (!isJsonContentType(request.headers.get("content-type"))) {
    return {
      status: 415,
      body: { error: "unsupported_media_type" as const },
    };
  }

  const lengthHeader = request.headers.get("content-length");
  if (lengthHeader !== null) {
    const length = Number(lengthHeader);
    if (Number.isFinite(length) && length > MAX_OAUTH_CLIENT_BODY_BYTES) {
      return { status: 413, body: { error: "payload_too_large" as const } };
    }
  }
  if (!request.body) {
    return { status: 400, body: { error: "invalid_json" as const } };
  }

  const reader = request.body.getReader();
  try {
    const first = await reader.read();
    if (first.done) {
      return { status: 400, body: { error: "invalid_json" as const } };
    }
    let bytes = first.value.byteLength;
    if (bytes > MAX_OAUTH_CLIENT_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      return { status: 413, body: { error: "payload_too_large" as const } };
    }

    const second = await reader.read();
    if (second.done) {
      return {
        input: JSON.parse(SINGLE_CHUNK_DECODER.decode(first.value)) as unknown,
      };
    }

    bytes += second.value.byteLength;
    if (bytes > MAX_OAUTH_CLIENT_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      return { status: 413, body: { error: "payload_too_large" as const } };
    }

    const decoder = new TextDecoder();
    let text = decoder.decode(first.value, { stream: true });
    text += decoder.decode(second.value, { stream: true });
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_OAUTH_CLIENT_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        return { status: 413, body: { error: "payload_too_large" as const } };
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return { input: JSON.parse(text) as unknown };
  } catch {
    // Never echo parser exceptions, submitted metadata or stream errors.
    return { status: 400, body: { error: "invalid_json" as const } };
  } finally {
    reader.releaseLock();
  }
}
