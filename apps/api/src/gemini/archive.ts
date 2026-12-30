import { GEMINI_LIMITS, GeminiProfileError } from "./contract";

const LOCAL_HEADER = 0x04034b50;
const CENTRAL_HEADER = 0x02014b50;
const END_RECORD = 0x06054b50;
const LOCAL_HEADER_BYTES = 30;
const CENTRAL_HEADER_BYTES = 46;
const END_RECORD_BYTES = 22;
const ZIP64_EXTRA = 0x0001;

const FLAG_DATA_DESCRIPTOR = 0x0008;
const FLAG_UTF8 = 0x0800;
/** Encrypted, compressed patch data, strong encryption, masked headers. */
const UNSUPPORTED_FLAGS = 0x0001 | 0x0020 | 0x0040 | 0x2000;

const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;

/** 1980-01-01, the earliest DOS date. Fixed so output is deterministic. */
const DOS_DATE = 0x0021;
const UNIX_REGULAR_FILE = 0o100644;

/**
 * Deflate expands up to ~1032x and a decompressor may emit everything one write
 * produces before we can read it. Small writes cap that at ~4 MiB.
 */
const INFLATE_INPUT_BYTES = 4 * 1024;
const UTF8_ENCODER = new TextEncoder();
const STRICT_UTF8_DECODER = new TextDecoder("utf-8", {
  fatal: true,
  ignoreBOM: true,
});
const WINDOWS_DRIVE_PREFIX = /^[a-z]:/i;
const CONTROL_CHAR_REGEX = /\p{Cc}/u;

type Entry = {
  name: string;
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  /** Extent in the archive: local header start, data start, data end. */
  start: number;
  dataStart: number;
  end: number;
};

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  }
  return value;
});

function crc32(bytes: Uint8Array): number {
  let value = 0xffffffff;
  for (const byte of bytes) {
    value = (CRC_TABLE[(value ^ byte) & 0xff] ?? 0) ^ (value >>> 8);
  }
  return ~value >>> 0;
}

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function invalid(reason: string): GeminiProfileError {
  return new GeminiProfileError(
    "invalid_gemini_archive",
    `The ZIP archive could not be read: ${reason}.`,
  );
}

function tooLarge(reason: string): GeminiProfileError {
  return new GeminiProfileError(
    "gemini_archive_too_large",
    `The ZIP archive is too large: ${reason}.`,
  );
}

function writeInvalid(reason: string): GeminiProfileError {
  return new GeminiProfileError(
    "invalid_gemini_archive",
    `The ZIP archive could not be written: ${reason}.`,
  );
}

/** Stored (uncompressed) ZIP. The same entries always give the same bytes. */
export function writeZip(
  entries: ReadonlyArray<{ name: string; data: Uint8Array }>,
): Uint8Array<ArrayBuffer> {
  if (entries.length > GEMINI_LIMITS.maxEntries) {
    throw new GeminiProfileError(
      "gemini_export_too_large",
      `The export has more than ${GEMINI_LIMITS.maxEntries} files.`,
    );
  }
  const seen = new Set<string>();
  const files = entries.map(({ name, data }) => {
    const problem = unsafeNameReason(name);
    if (problem) throw writeInvalid(problem);
    const rawName = UTF8_ENCODER.encode(name);
    if (
      rawName.length > 0xffff ||
      STRICT_UTF8_DECODER.decode(rawName) !== name
    ) {
      throw writeInvalid("an entry name is not valid UTF-8");
    }
    const key = canonicalName(name);
    if (seen.has(key)) throw writeInvalid("two entries have the same name");
    seen.add(key);
    return {
      name: rawName,
      data,
      crc: crc32(data),
    };
  });
  const centralStart = files.reduce(
    (total, { name, data }) =>
      total + LOCAL_HEADER_BYTES + name.length + data.length,
    0,
  );
  const centralSize = files.reduce(
    (total, { name }) => total + CENTRAL_HEADER_BYTES + name.length,
    0,
  );
  const totalSize = centralStart + centralSize + END_RECORD_BYTES;
  // Also keeps every size and offset far below the ZIP64 thresholds.
  if (totalSize > GEMINI_LIMITS.maxArchiveBytes) {
    throw new GeminiProfileError(
      "gemini_export_too_large",
      "The export is too large for a Gemini archive.",
    );
  }

  const out = new Uint8Array(totalSize);
  const view = viewOf(out);
  let local = 0;
  let central = centralStart;
  for (const { name, data, crc } of files) {
    // Version needed through name length is laid out identically in both headers.
    const writeShared = (at: number) => {
      view.setUint16(at, 20, true);
      view.setUint16(at + 2, FLAG_UTF8, true);
      view.setUint16(at + 4, METHOD_STORED, true);
      view.setUint16(at + 8, DOS_DATE, true);
      view.setUint32(at + 10, crc, true);
      view.setUint32(at + 14, data.length, true);
      view.setUint32(at + 18, data.length, true);
      view.setUint16(at + 22, name.length, true);
    };
    view.setUint32(central, CENTRAL_HEADER, true);
    view.setUint16(central + 4, (3 << 8) | 20, true); // made by: Unix
    writeShared(central + 6);
    view.setUint32(central + 38, UNIX_REGULAR_FILE * 0x10000, true);
    view.setUint32(central + 42, local, true);
    out.set(name, central + CENTRAL_HEADER_BYTES);
    central += CENTRAL_HEADER_BYTES + name.length;

    view.setUint32(local, LOCAL_HEADER, true);
    writeShared(local + 4);
    out.set(name, local + LOCAL_HEADER_BYTES);
    out.set(data, local + LOCAL_HEADER_BYTES + name.length);
    local += LOCAL_HEADER_BYTES + name.length + data.length;
  }
  view.setUint32(central, END_RECORD, true);
  view.setUint16(central + 8, files.length, true);
  view.setUint16(central + 10, files.length, true);
  view.setUint32(central + 12, centralSize, true);
  view.setUint32(central + 16, centralStart, true);
  return out;
}

/**
 * Reads an untrusted ZIP. The central directory is authoritative and everything
 * structural is validated before any data is inflated. Directories and macOS
 * metadata are checked and counted against the limits but not returned.
 */
export async function readZip(
  bytes: Uint8Array,
): Promise<Map<string, Uint8Array<ArrayBuffer>>> {
  if (bytes.length > GEMINI_LIMITS.maxArchiveBytes) {
    throw tooLarge("the file exceeds the upload limit");
  }
  const entries = readDirectory(bytes);
  assertNoOverlap(entries);

  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  let budget = GEMINI_LIMITS.maxInflatedBytes;
  for (const entry of entries) {
    const data = await readEntry(bytes, entry, budget);
    budget -= data.length;
    if (entry.name.endsWith("/")) {
      if (data.length > 0) {
        throw invalid("a directory contains data");
      }
    } else if (!isMacMetadata(entry.name)) {
      files.set(entry.name, data);
    }
  }
  return files;
}

function readDirectory(bytes: Uint8Array): Entry[] {
  const view = viewOf(bytes);
  const endRecord = findEndRecord(view);
  const count = view.getUint16(endRecord + 10, true);
  const size = view.getUint32(endRecord + 12, true);
  const start = view.getUint32(endRecord + 16, true);
  if (count === 0xffff || size === 0xffffffff || start === 0xffffffff) {
    throw invalid("ZIP64 is not supported");
  }
  if (
    view.getUint16(endRecord + 4, true) !== 0 ||
    view.getUint16(endRecord + 6, true) !== 0 ||
    view.getUint16(endRecord + 8, true) !== count
  ) {
    throw invalid("multi-part archives are not supported");
  }
  // Exact, so prepended data and ZIP64 or signature records are refused too.
  if (start + size !== endRecord) {
    throw invalid("the file list is misplaced");
  }
  if (count > GEMINI_LIMITS.maxEntries) {
    throw tooLarge("it has too many entries");
  }

  const entries: Entry[] = [];
  const seen = new Set<string>();
  let offset = start;
  for (let index = 0; index < count; index += 1) {
    if (
      offset + CENTRAL_HEADER_BYTES > endRecord ||
      view.getUint32(offset, true) !== CENTRAL_HEADER
    ) {
      throw invalid("the file list is damaged");
    }
    const nameEnd =
      offset + CENTRAL_HEADER_BYTES + view.getUint16(offset + 28, true);
    const extraEnd = nameEnd + view.getUint16(offset + 30, true);
    const next = extraEnd + view.getUint16(offset + 32, true);
    if (next > endRecord) {
      throw invalid("the file list is damaged");
    }
    const entry = readEntryHeaders(bytes, view, {
      offset,
      nameEnd,
      extraEnd,
      centralStart: start,
    });
    const key = canonicalName(entry.name);
    if (seen.has(key)) {
      throw invalid("two entries have the same name");
    }
    seen.add(key);
    entries.push(entry);
    offset = next;
  }
  if (offset !== endRecord) {
    throw invalid("the file list does not match its entry count");
  }
  return entries;
}

function findEndRecord(view: DataView): number {
  const last = view.byteLength - END_RECORD_BYTES;
  const first = Math.max(0, last - 0xffff);
  for (let offset = last; offset >= first; offset -= 1) {
    if (
      view.getUint32(offset, true) === END_RECORD &&
      offset + END_RECORD_BYTES + view.getUint16(offset + 20, true) ===
        view.byteLength
    ) {
      return offset;
    }
  }
  throw invalid("it is not a complete ZIP file");
}

/** Validates one central header and the local header it points to. */
function readEntryHeaders(
  bytes: Uint8Array,
  view: DataView,
  at: {
    offset: number;
    nameEnd: number;
    extraEnd: number;
    centralStart: number;
  },
): Entry {
  const { offset, nameEnd, extraEnd, centralStart } = at;
  const method = view.getUint16(offset + 10, true);
  const crc = view.getUint32(offset + 16, true);
  const compressedSize = view.getUint32(offset + 20, true);
  const size = view.getUint32(offset + 24, true);
  const start = view.getUint32(offset + 42, true);
  assertSupportedFlags(view.getUint16(offset + 8, true));
  if (
    compressedSize === 0xffffffff ||
    size === 0xffffffff ||
    start === 0xffffffff ||
    hasZip64Extra(view, nameEnd, extraEnd)
  ) {
    throw invalid("ZIP64 is not supported");
  }
  if (view.getUint16(offset + 34, true) !== 0) {
    throw invalid("multi-part archives are not supported");
  }
  if (method !== METHOD_STORED && method !== METHOD_DEFLATE) {
    throw invalid("it uses an unsupported compression method");
  }
  const fileType = (view.getUint32(offset + 38, true) >>> 16) & 0o170000;
  if (fileType !== 0 && fileType !== 0o100000 && fileType !== 0o040000) {
    throw invalid("links and special files are not allowed");
  }
  const rawName = bytes.subarray(offset + CENTRAL_HEADER_BYTES, nameEnd);
  const name = decodeName(rawName);

  if (
    start + LOCAL_HEADER_BYTES > centralStart ||
    view.getUint32(start, true) !== LOCAL_HEADER
  ) {
    throw invalid("an entry is misplaced");
  }
  const localFlags = view.getUint16(start + 6, true);
  assertSupportedFlags(localFlags);
  const localNameStart = start + LOCAL_HEADER_BYTES;
  const localNameEnd = localNameStart + view.getUint16(start + 26, true);
  const dataStart = localNameEnd + view.getUint16(start + 28, true);
  const end = dataStart + compressedSize;
  if (end > centralStart) {
    throw invalid("an entry is misplaced");
  }
  if (hasZip64Extra(view, localNameEnd, dataStart)) {
    throw invalid("ZIP64 is not supported");
  }
  const localName = bytes.subarray(localNameStart, localNameEnd);
  if (
    view.getUint16(start + 8, true) !== method ||
    localName.length !== rawName.length ||
    localName.some((byte, index) => byte !== rawName[index])
  ) {
    throw invalid("an entry does not match the file list");
  }
  // Streaming writers leave these blank and put them after the data instead.
  // That trailing copy is not consulted: the central directory has the values.
  if (
    (localFlags & FLAG_DATA_DESCRIPTOR) === 0 &&
    (view.getUint32(start + 14, true) !== crc ||
      view.getUint32(start + 18, true) !== compressedSize ||
      view.getUint32(start + 22, true) !== size)
  ) {
    throw invalid("an entry does not match the file list");
  }
  return { name, method, crc, compressedSize, size, start, dataStart, end };
}

function assertSupportedFlags(flags: number) {
  if ((flags & UNSUPPORTED_FLAGS) !== 0) {
    throw invalid("encrypted or patched archives are not supported");
  }
}

/** Malformed padding after the last whole field is tolerated, as tools do. */
function hasZip64Extra(view: DataView, start: number, end: number): boolean {
  for (let offset = start; offset + 4 <= end;) {
    if (view.getUint16(offset, true) === ZIP64_EXTRA) {
      return true;
    }
    offset += 4 + view.getUint16(offset + 2, true);
  }
  return false;
}

function unsafeNameReason(name: string): string | undefined {
  if (
    name === "" ||
    name.startsWith("/") ||
    name.includes("\\") ||
    WINDOWS_DRIVE_PREFIX.test(name) ||
    CONTROL_CHAR_REGEX.test(name) ||
    name.split("/").includes("..")
  ) {
    return "an entry has an unsafe name";
  }
  return undefined;
}

function decodeName(raw: Uint8Array): string {
  let name: string;
  try {
    // Some tools (macOS) write UTF-8 without the flag, so always expect it.
    name = STRICT_UTF8_DECODER.decode(raw);
  } catch {
    throw invalid("an entry name is not valid UTF-8");
  }
  const problem = unsafeNameReason(name);
  if (problem) throw invalid(problem);
  return name;
}

/** Names that would land on the same file on a case-insensitive disk. */
function canonicalName(name: string): string {
  return name
    .normalize("NFC")
    .toLowerCase()
    .split("/")
    .filter((segment) => segment !== "" && segment !== ".")
    .join("/");
}

function isMacMetadata(name: string): boolean {
  const segments = name.split("/");
  return segments[0] === "__MACOSX" || segments.at(-1) === ".DS_Store";
}

function assertNoOverlap(entries: readonly Entry[]) {
  let previousEnd = 0;
  for (const { start, end } of [...entries].sort((a, b) => a.start - b.start)) {
    if (start < previousEnd) {
      throw invalid("entries overlap");
    }
    previousEnd = end;
  }
}

async function readEntry(
  bytes: Uint8Array,
  entry: Entry,
  budget: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const raw = bytes.subarray(entry.dataStart, entry.end);
  let data: Uint8Array<ArrayBuffer>;
  if (entry.method === METHOD_DEFLATE) {
    data = await inflate(raw, budget);
  } else if (raw.length > budget) {
    throw tooLarge("its contents exceed the size limit");
  } else {
    data = raw.slice();
  }
  if (data.length !== entry.size || crc32(data) !== entry.crc) {
    throw invalid("an entry is damaged");
  }
  return data;
}

async function inflate(
  raw: Uint8Array,
  budget: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new DecompressionStream("deflate-raw");
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();
  // Failures surface through read() and `written`; these would be unhandled.
  writer.closed.catch(() => {});
  reader.closed.catch(() => {});

  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let total = 0;

  // workerd accepts every write without backpressure and buffers the output, so
  // a bomb would be fully inflated before the budget check saw it. Feed the next
  // piece only once the reader has gone quiet, i.e. has drained the last one.
  const written = (async () => {
    for (let at = 0; at < raw.length; at += INFLATE_INPUT_BYTES) {
      await writer.write(raw.slice(at, at + INFLATE_INPUT_BYTES));
      let seen: number;
      do {
        seen = total;
        await new Promise((resolve) => setTimeout(resolve, 0));
      } while (total !== seen);
      if (total > budget) {
        return;
      }
    }
    await writer.close();
  })();
  written.catch(() => {});

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      total += value.length;
      if (total > budget) {
        // Not awaited: a pending write may never settle once cancelled.
        reader.cancel().catch(() => {});
        writer.abort().catch(() => {});
        throw tooLarge("its contents exceed the size limit");
      }
      chunks.push(value);
    }
    // Rejects on truncated input and on bytes after the final block.
    await written;
  } catch (error) {
    throw error instanceof GeminiProfileError
      ? error
      : invalid("an entry is damaged");
  }

  if (chunks.length === 1) {
    return chunks[0]!;
  }
  const data = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.length;
  }
  return data;
}
