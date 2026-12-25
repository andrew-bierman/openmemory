import { describe, expect, test } from "vitest";
import { readZip, writeZip } from "../src/gemini/archive";
import { GEMINI_LIMITS, GeminiProfileError } from "../src/gemini/contract";

/**
 * Info-ZIP `zip -r -z`: archive comment, UT/ux extra fields, directories,
 * a deflated file, and `__MACOSX/` and `.DS_Store` entries.
 */
const INFO_ZIP = [
  "UEsDBAoAAAAAAAAAIlwAAAAAAAAAAAAAAAAJABwAX19NQUNPU1gvVVQJAAOACldpk+kta3V4",
  "CwABBOgDAAAE6AMAAFBLAwQKAAAAAAAAACJcAAAAAAAAAAAAAAAADwAcAF9fTUFDT1NYL25v",
  "dGVzL1VUCQADgApXaZPpLWt1eAsAAQToAwAABOgDAABQSwMECgAAAAAAAAAiXBUm2/sBAAAA",
  "AQAAABUAHABfX01BQ09TWC9ub3Rlcy8uX2EubWRVVAkAA4AKV2mACldpdXgLAAEE6AMAAATo",
  "AwAAeVBLAwQKAAAAAAAAACJcAAAAAAAAAAAAAAAABgAcAG5vdGVzL1VUCQADgApXaZPpLWt1",
  "eAsAAQToAwAABOgDAABQSwMECgAACAAAAAAiXCOEnGYNAAAADQAAAA4AHABub3Rlcy9jYWbD",
  "qS5tZFVUCQADgApXaYAKV2l1eAsAAQToAwAABOgDAABuZXN0ZWQgY2Fmw6kKUEsDBBQAAAAI",
  "AAAAIlx1GE+IMAAAAEAAAAARABwAZ2VtaW5pLW1lbW9yeS50eHRVVAkAA4AKV2mACldpdXgL",
  "AAEE6AMAAAToAwAA88wrSS1KLS4pVlBTCChKTQNy8pJTi7lCMlIVSotTixRyMrNTixVKUhP1",
  "FLCIcQEAUEsDBAoAAAAAAAAAIlyDFtyMAQAAAAEAAAAJABwALkRTX1N0b3JlVVQJAAOACldp",
  "gApXaXV4CwABBOgDAAAE6AMAAHhQSwECHgMKAAAAAAAAACJcAAAAAAAAAAAAAAAACQAYAAAA",
  "AAAAABAA7UEAAAAAX19NQUNPU1gvVVQFAAOACldpdXgLAAEE6AMAAAToAwAAUEsBAh4DCgAA",
  "AAAAAAAiXAAAAAAAAAAAAAAAAA8AGAAAAAAAAAAQAO1BQwAAAF9fTUFDT1NYL25vdGVzL1VU",
  "BQADgApXaXV4CwABBOgDAAAE6AMAAFBLAQIeAwoAAAAAAAAAIlwVJtv7AQAAAAEAAAAVABgA",
  "AAAAAAEAAACkgYwAAABfX01BQ09TWC9ub3Rlcy8uX2EubWRVVAUAA4AKV2l1eAsAAQToAwAA",
  "BOgDAABQSwECHgMKAAAAAAAAACJcAAAAAAAAAAAAAAAABgAYAAAAAAAAABAA7UHcAAAAbm90",
  "ZXMvVVQFAAOACldpdXgLAAEE6AMAAAToAwAAUEsBAh4DCgAACAAAAAAiXCOEnGYNAAAADQAA",
  "AA4AGAAAAAAAAQAAAKSBHAEAAG5vdGVzL2NhZsOpLm1kVVQFAAOACldpdXgLAAEE6AMAAATo",
  "AwAAUEsBAh4DFAAAAAgAAAAiXHUYT4gwAAAAQAAAABEAGAAAAAAAAQAAAKSBcQEAAGdlbWlu",
  "aS1tZW1vcnkudHh0VVQFAAOACldpdXgLAAEE6AMAAAToAwAAUEsBAh4DCgAAAAAAAAAiXIMW",
  "3IwBAAAAAQAAAAkAGAAAAAAAAQAAAKSB7AEAAC5EU19TdG9yZVVUBQADgApXaXV4CwABBOgD",
  "AAAE6AMAAFBLBQYAAAAABwAHAEUCAAAwAgAADwBhcmNoaXZlIGNvbW1lbnQ=",
].join("");
/** Info-ZIP `zip -r - ... | cat`: data descriptors, sizes partly blank. */
const INFO_ZIP_STREAMED = [
  "UEsDBBQACAAIAAAAIlwAAAAAAAAAAEAAAAARABwAZ2VtaW5pLW1lbW9yeS50eHRVVAkAA4AK",
  "V2mT6S1rdXgLAAEE6AMAAAToAwAA88wrSS1KLS4pVlBTCChKTQNy8pJTi7lCMlIVSotTixRy",
  "MrNTixVKUhP1FLCIcQEAUEsHCHUYT4gwAAAAQAAAAFBLAwQKAAAAAAAAACJcAAAAAAAAAAAA",
  "AAAABgAcAG5vdGVzL1VUCQADgApXaZPpLWt1eAsAAQToAwAABOgDAABQSwMEFAAICAgAAAAi",
  "XAAAAAAAAAAADQAAAA4AHABub3Rlcy9jYWbDqS5tZFVUCQADgApXaZPpLWt1eAsAAQToAwAA",
  "BOgDAADLSy0uSU1RSE5MO7ySCwBQSwcII4ScZg8AAAANAAAAUEsBAh4DFAAIAAgAAAAiXHUY",
  "T4gwAAAAQAAAABEAGAAAAAAAAQAAAKSBAAAAAGdlbWluaS1tZW1vcnkudHh0VVQFAAOACldp",
  "dXgLAAEE6AMAAAToAwAAUEsBAh4DCgAAAAAAAAAiXAAAAAAAAAAAAAAAAAYAGAAAAAAAAAAQ",
  "AO1BiwAAAG5vdGVzL1VUBQADgApXaXV4CwABBOgDAAAE6AMAAFBLAQIeAxQACAgIAAAAIlwj",
  "hJxmDwAAAA0AAAAOABgAAAAAAAEAAACkgcsAAABub3Rlcy9jYWbDqS5tZFVUBQADgApXaXV4",
  "CwABBOgDAAAE6AMAAFBLBQYAAAAAAwADAPcAAAAyAQAAAAA=",
].join("");
/** Python `zipfile` writing to an unseekable stream: data descriptors. */
const PYTHON_STREAMED = [
  "UEsDBBQACAAIAAAAIlwAAAAAAAAAAAAAAAARAAAAZ2VtaW5pLW1lbW9yeS50eHQrLilKTcxN",
  "TVEoRmdwAQBQSwcIpuFfDg8AAAAbAAAAUEsDBBQACAgIAAAAIlwAAAAAAAAAAAAAAAAOAAAA",
  "bm90ZXMvY2Fmw6kubWTLSy0uSU3hAgBQSwcIjZWr6wkAAAAHAAAAUEsBAhQDFAAIAAgAAAAi",
  "XKbhXw4PAAAAGwAAABEAAAAAAAAAAAAAAIABAAAAAGdlbWluaS1tZW1vcnkudHh0UEsBAhQD",
  "FAAICAgAAAAiXI2Vq+sJAAAABwAAAA4AAAAAAAAAAAAAAIABTgAAAG5vdGVzL2NhZsOpLm1k",
  "UEsFBgAAAAACAAIAewAAAJMAAAAAAA==",
].join("");

const text = (value: string) => new TextEncoder().encode(value);
const fromBase64 = (value: string) =>
  Uint8Array.from(atob(value), (char) => char.charCodeAt(0));

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart])
    .stream()
    .pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Little-endian fields as [width in bytes, value]. */
function record(...fields: Array<[2 | 4, number]>): Uint8Array {
  const out = new Uint8Array(fields.reduce((sum, [width]) => sum + width, 0));
  const view = new DataView(out.buffer);
  let offset = 0;
  for (const [width, value] of fields) {
    if (width === 2) {
      view.setUint16(offset, value, true);
    } else {
      view.setUint32(offset, value, true);
    }
    offset += width;
  }
  return out;
}

type Header = {
  name: string | Uint8Array;
  flags: number;
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  extra: Uint8Array;
};
type Spec = Partial<Header> & {
  name: string | Uint8Array;
  /** Bytes stored in the archive; sizes and CRC default to describe them. */
  raw?: Uint8Array;
  attributes?: number;
  offset?: number;
  disk?: number;
  /** Local header fields that should differ from the central ones. */
  local?: Partial<Header>;
};
type End = Partial<{
  disk: number;
  centralDisk: number;
  diskCount: number;
  count: number;
  size: number;
  start: number;
  comment: Uint8Array;
}>;

const nameBytes = (name: string | Uint8Array) =>
  typeof name === "string" ? text(name) : name;

function zip(
  specs: readonly Spec[],
  end: End = {},
  beforeEnd: Uint8Array = new Uint8Array(),
): Uint8Array {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let position = 0;
  for (const { raw = text("data"), local, ...spec } of specs) {
    const header: Header = {
      flags: 0,
      method: 0,
      crc: crc32(raw),
      compressedSize: raw.length,
      size: raw.length,
      extra: new Uint8Array(),
      ...spec,
    };
    const shared = (fields: Header): Array<[2 | 4, number]> => [
      [2, 20],
      [2, fields.flags],
      [2, fields.method],
      [2, 0],
      [2, 0x21],
      [4, fields.crc],
      [4, fields.compressedSize],
      [4, fields.size],
      [2, nameBytes(fields.name).length],
      [2, fields.extra.length],
    ];
    const localHeader = { ...header, ...local };
    const localBytes = concat([
      record([4, 0x04034b50], ...shared(localHeader)),
      nameBytes(localHeader.name),
      localHeader.extra,
      raw,
    ]);
    locals.push(localBytes);
    centrals.push(
      record(
        [4, 0x02014b50],
        [2, (3 << 8) | 20],
        ...shared(header),
        [2, 0],
        [2, spec.disk ?? 0],
        [2, 0],
        [4, spec.attributes ?? 0],
        [4, spec.offset ?? position],
      ),
      nameBytes(header.name),
      header.extra,
    );
    position += localBytes.length;
  }
  const central = concat(centrals);
  const comment = end.comment ?? new Uint8Array();
  return concat([
    ...locals,
    central,
    beforeEnd,
    record(
      [4, 0x06054b50],
      [2, end.disk ?? 0],
      [2, end.centralDisk ?? 0],
      [2, end.diskCount ?? end.count ?? specs.length],
      [2, end.count ?? specs.length],
      [4, end.size ?? central.length],
      [4, end.start ?? position],
      [2, comment.length],
    ),
    comment,
  ]);
}

async function failure(bytes: Uint8Array): Promise<GeminiProfileError> {
  try {
    await readZip(bytes);
  } catch (error) {
    expect(error).toBeInstanceOf(GeminiProfileError);
    return error as GeminiProfileError;
  }
  throw new Error("expected readZip to reject");
}

/** Checks the reason too, so a fixture cannot pass by tripping another guard. */
async function expectInvalid(bytes: Uint8Array, reason: RegExp) {
  const error = await failure(bytes);
  expect(error.code).toBe("invalid_gemini_archive");
  expect(error.message).toMatch(reason);
}

async function readText(bytes: Uint8Array): Promise<Record<string, string>> {
  const files = await readZip(bytes);
  return Object.fromEntries(
    [...files].map(([name, data]) => [name, new TextDecoder().decode(data)]),
  );
}

describe("writeZip", () => {
  const entries = [
    { name: "gemini-memory.txt", data: text("Likes tea ☕\n") },
    { name: "nested/café.json", data: text("{}") },
    { name: "empty.txt", data: new Uint8Array() },
  ];

  test("round-trips through readZip", async () => {
    expect([...(await readZip(writeZip(entries)))]).toEqual(
      entries.map(({ name, data }) => [name, data]),
    );
    expect((await readZip(writeZip([]))).size).toBe(0);
  });

  test("is deterministic, down to pinned bytes", () => {
    expect(writeZip(entries)).toEqual(writeZip(entries));
    expect(btoa(String.fromCharCode(...writeZip([entries[1]!])))).toBe(
      "UEsDBBQAAAgAAAAAIQBDv6ajAgAAAAIAAAARAAAAbmVzdGVkL2NhZsOpLmpzb257fVBLAQIUAxQAAAgAAAAAIQBDv6ajAgAAAAIAAAARAAAAAAAAAAAAAACkgQAAAABuZXN0ZWQvY2Fmw6kuanNvblBLBQYAAAAAAQABAD8AAAAxAAAAAAA=",
    );
  });

  test("refuses to write an archive the reader would refuse", () => {
    const data = new Uint8Array(GEMINI_LIMITS.maxArchiveBytes);
    expect(() => writeZip([{ name: "a", data }])).toThrow(
      expect.objectContaining({ code: "gemini_export_too_large" }),
    );
  });
});

describe("readZip interoperability", () => {
  test("reads Info-ZIP output and skips directories and macOS metadata", async () => {
    expect(await readText(fromBase64(INFO_ZIP))).toEqual({
      "gemini-memory.txt":
        "Interests & Preferences\nThe user likes tea. The user likes tea.\n",
      "notes/café.md": "nested café\n",
    });
  });

  test("reads streamed archives with data descriptors", async () => {
    expect(await readText(fromBase64(INFO_ZIP_STREAMED))).toEqual({
      "gemini-memory.txt":
        "Interests & Preferences\nThe user likes tea. The user likes tea.\n",
      "notes/café.md": "nested café\n",
    });
    expect(await readText(fromBase64(PYTHON_STREAMED))).toEqual({
      "gemini-memory.txt": "streamed streamed streamed\n",
      "notes/café.md": "nested\n",
    });
  });

  test("reads a view into a larger buffer without aliasing it", async () => {
    const archive = zip([{ name: "a.txt" }]);
    const view = concat([text("pad"), archive, text("pad")]).subarray(
      3,
      3 + archive.length,
    );
    const files = await readZip(view);
    view.fill(0);
    expect(files.get("a.txt")).toEqual(text("data"));
  });

  test("tolerates a comment that contains an end-record signature", async () => {
    const comment = concat([record([4, 0x06054b50]), new Uint8Array(40)]);
    expect(await readText(zip([{ name: "a.txt" }], { comment }))).toEqual({
      "a.txt": "data",
    });
  });
});

describe("readZip limits", () => {
  test("rejects an oversized archive before parsing it", async () => {
    const error = await failure(
      new Uint8Array(GEMINI_LIMITS.maxArchiveBytes + 1),
    );
    expect(error.code).toBe("gemini_archive_too_large");
  });

  test("counts every entry, including directories and macOS metadata", async () => {
    const specs = (count: number): Spec[] =>
      Array.from({ length: count }, (_, index) =>
        index % 2
          ? { name: `dir${index}/`, raw: new Uint8Array() }
          : { name: `__MACOSX/${index}` },
      );
    expect((await readZip(zip(specs(GEMINI_LIMITS.maxEntries)))).size).toBe(0);
    const error = await failure(zip(specs(GEMINI_LIMITS.maxEntries + 1)));
    expect(error.code).toBe("gemini_archive_too_large");
  });

  test("stops a zip bomb whose declared sizes look harmless", async () => {
    const raw = await deflate(new Uint8Array(128 * 1024 * 1024));
    expect(raw.length).toBeLessThan(1024 * 1024);
    for (const name of ["a.txt", "__MACOSX/a", "dir/"]) {
      const error = await failure(
        zip([{ name, raw, method: 8, size: 10, crc: 0 }]),
      );
      expect(error.code).toBe("gemini_archive_too_large");
    }
  });

  test("stops feeding a decompressor that has no backpressure", async () => {
    // Emulates workerd, which accepts every write at once, buffers the output
    // and hands it to the reader on a later turn. Bun's own stream does not.
    const count = { writes: 0, reads: 0 };
    class Eager {
      writable = new WritableStream<Uint8Array>({
        write() {
          count.writes += 1;
        },
      });
      readable = new ReadableStream<Uint8Array>(
        {
          async pull(controller) {
            do {
              await new Promise((resolve) => setImmediate(resolve));
            } while (count.reads >= count.writes);
            count.reads += 1;
            controller.enqueue(new Uint8Array(4 * 1024 * 1024));
          },
        },
        { highWaterMark: 0 },
      );
    }
    const original = globalThis.DecompressionStream;
    globalThis.DecompressionStream =
      Eager as unknown as typeof DecompressionStream;
    try {
      const raw = new Uint8Array(1024 * 1024);
      const error = await failure(zip([{ name: "a", raw, method: 8 }]));
      expect(error.code).toBe("gemini_archive_too_large");
      // The 7th 4 MiB output passes the 24 MiB budget; 256 writes are queued.
      expect(count.writes).toBeLessThan(12);
    } finally {
      globalThis.DecompressionStream = original;
    }
  });

  test("shares one inflation budget across entries", async () => {
    const half = new Uint8Array(GEMINI_LIMITS.maxInflatedBytes / 2);
    const raw = await deflate(half);
    const spec = { raw, method: 8, size: half.length, crc: crc32(half) };
    const pair = [
      { ...spec, name: "a" },
      { ...spec, name: "b" },
    ];
    expect((await readZip(zip(pair))).size).toBe(2);
    const error = await failure(zip([...pair, { name: "c", raw: text("x") }]));
    expect(error.code).toBe("gemini_archive_too_large");
  });
});

describe("readZip structure guards", () => {
  const one = [{ name: "a.txt" }];
  const zip64Extra = record([2, 1], [2, 8], [4, 4], [4, 0]);

  test("rejects files without a usable end record", async () => {
    const good = zip(one);
    for (const bytes of [
      new Uint8Array(),
      text("plain text, long enough to hold an end record"),
      good.subarray(0, -1),
      concat([good, text("x")]),
    ]) {
      await expectInvalid(bytes, /not a complete ZIP/);
    }
  });

  test("rejects a file list that is misplaced or has the wrong count", async () => {
    await expectInvalid(zip(one, { start: 5 }), /list is misplaced/);
    await expectInvalid(zip(one, { size: 0xfffffff0 }), /list is misplaced/);
    await expectInvalid(
      concat([text("prefix"), zip(one)]),
      /list is misplaced/,
    );
    await expectInvalid(zip(one, { count: 0 }), /entry count/);
    await expectInvalid(zip(one, { count: 2 }), /list is damaged/);
    const longName = zip(one);
    const central = longName.length - 22 - 46 - 5;
    new DataView(longName.buffer).setUint16(central + 28, 0xfff0, true);
    await expectInvalid(longName, /list is damaged/);
  });

  test("rejects out-of-range entry offsets and sizes", async () => {
    await expectInvalid(
      zip([{ name: "a.txt", offset: 0xfffffff0 }]),
      /misplaced/,
    );
    await expectInvalid(zip([{ name: "a.txt", offset: 1 }]), /misplaced/);
    await expectInvalid(
      zip([{ name: "a.txt", compressedSize: 5 }]),
      /misplaced/,
    );
  });

  test("rejects local headers that disagree with the file list", async () => {
    for (const local of [
      { name: "b.txt" },
      { name: "a.txt2" },
      { method: 8 },
      { crc: 1 },
      { size: 1 },
      { compressedSize: 1 },
    ]) {
      await expectInvalid(zip([{ name: "a.txt", local }]), /does not match/);
    }
  });

  test("rejects overlapping entries", async () => {
    const inner = zip([{ name: "b" }]).subarray(0, 30 + 1 + 4);
    const archive = zip([
      { name: "a", raw: inner },
      // Its central record points at the header hidden inside entry "a".
      { name: "b", offset: 31 },
    ]);
    await expectInvalid(archive, /overlap/);
    await expectInvalid(
      zip([{ name: "a" }, { name: "b", local: { name: "b" }, offset: 0 }]),
      /does not match/,
    );
  });

  test("rejects encryption in either header", async () => {
    for (const flags of [0x1, 0x20, 0x40, 0x2000]) {
      await expectInvalid(zip([{ name: "a", flags }]), /encrypted/);
      await expectInvalid(zip([{ name: "a", local: { flags } }]), /encrypted/);
    }
  });

  test("rejects ZIP64 and multi-part archives", async () => {
    for (const bytes of [
      zip(one, { count: 0xffff }),
      zip(one, { size: 0xffffffff }),
      zip(one, { start: 0xffffffff }),
      zip([{ name: "a", size: 0xffffffff }]),
      zip([{ name: "a", compressedSize: 0xffffffff }]),
      zip([{ name: "a", offset: 0xffffffff }]),
      zip([{ name: "a", extra: zip64Extra, local: { extra: text("") } }]),
      zip([{ name: "a", local: { extra: zip64Extra } }]),
    ]) {
      await expectInvalid(bytes, /ZIP64/);
    }
    // A ZIP64 locator in front of an otherwise ordinary end record.
    await expectInvalid(
      zip(one, {}, record([4, 0x07064b50], [4, 0], [4, 0], [4, 0], [4, 1])),
      /list is misplaced/,
    );
    for (const bytes of [
      zip(one, { disk: 1 }),
      zip(one, { centralDisk: 1 }),
      zip(one, { diskCount: 0 }),
      zip([{ name: "a", disk: 1 }]),
    ]) {
      await expectInvalid(bytes, /multi-part/);
    }
  });

  test("rejects unsupported methods, links and special files", async () => {
    for (const method of [1, 9, 12, 14, 93, 99]) {
      await expectInvalid(zip([{ name: "a", method }]), /method/);
    }
    for (const mode of [0o120777, 0o010644, 0o020644, 0o140755]) {
      await expectInvalid(
        zip([{ name: "a", attributes: mode * 0x10000 }]),
        /links and special/,
      );
    }
  });
});

describe("readZip data guards", () => {
  test("rejects CRC and size mismatches", async () => {
    const data = text("hello hello hello hello");
    const good = {
      name: "a",
      raw: await deflate(data),
      method: 8,
      size: data.length,
      crc: crc32(data),
    };
    expect(await readText(zip([good]))).toEqual({
      a: "hello hello hello hello",
    });
    await expectInvalid(zip([{ name: "a", crc: 1 }]), /entry is damaged/);
    await expectInvalid(zip([{ name: "a", size: 3 }]), /entry is damaged/);
    await expectInvalid(zip([{ ...good, crc: 1 }]), /entry is damaged/);
    await expectInvalid(zip([{ ...good, size: 5 }]), /entry is damaged/);
  });

  test("rejects corrupt, truncated and trailing deflate data", async () => {
    // Incompressible, so the stream spans several input writes.
    const data = Uint8Array.from(
      { length: 20_000 },
      (_, index) => (Math.imul(index, 2654435761) >>> 24) ^ (index >>> 7),
    );
    const raw = await deflate(data);
    expect(raw.length).toBeGreaterThan(4096);
    const spec = {
      name: "a",
      method: 8,
      size: data.length,
      crc: crc32(data),
    };
    expect((await readZip(zip([{ ...spec, raw }]))).get("a")).toEqual(data);
    for (const damaged of [
      new Uint8Array(),
      raw.subarray(0, -1),
      concat([raw, text("x")]),
      concat([raw, new Uint8Array(10_000)]),
      concat([raw, raw]),
      new Uint8Array(50).fill(0xff),
    ]) {
      await expectInvalid(zip([{ ...spec, raw: damaged }]), /entry is damaged/);
    }
  });

  test("rejects a directory that carries data", async () => {
    await expectInvalid(zip([{ name: "dir/" }]), /directory contains data/);
  });
});

describe("readZip names", () => {
  test("rejects unsafe names", async () => {
    for (const name of [
      "",
      "/etc/passwd",
      "C:/a.txt",
      "c:a.txt",
      "dir\\a.txt",
      "..",
      "../a.txt",
      "a/../b.txt",
      "a/..",
      "a\u0000.txt",
      "a\n.txt",
      "a\u007F.txt",
      "a\u0085.txt",
    ]) {
      await expectInvalid(zip([{ name }]), /unsafe name/);
    }
  });

  test("rejects names that are not UTF-8", async () => {
    for (const name of [
      new Uint8Array([0x61, 0xff]),
      new Uint8Array([0xc0, 0xaf]),
      new Uint8Array([0xed, 0xa0, 0x80]),
    ]) {
      await expectInvalid(zip([{ name }]), /not valid UTF-8/);
    }
  });

  test("rejects duplicate names", async () => {
    for (const [first, second] of [
      ["a.txt", "a.txt"],
      ["a.txt", "A.TXT"],
      ["a.txt", "./a.txt"],
      ["d/a.txt", "d//a.txt"],
      ["caf\u00E9", "cafe\u0301"],
      ["__MACOSX/a", "__macosx/A"],
    ] as const) {
      await expectInvalid(
        zip([{ name: first }, { name: second }]),
        /same name/,
      );
    }
  });

  test("accepts ordinary nested and dotted names", async () => {
    const names = [
      "a/b/c.txt",
      "..a.txt",
      "a..b/c...txt",
      ".hidden",
      "日本.md",
    ];
    expect([
      ...(await readZip(zip(names.map((name) => ({ name }))))).keys(),
    ]).toEqual(names);
  });

  test("never echoes names or content in errors", async () => {
    const secret = "s3cret";
    for (const bytes of [
      zip([{ name: `../${secret}` }]),
      zip([{ name: secret }, { name: secret }]),
      zip([{ name: secret, raw: text(secret), crc: 1 }]),
      zip([{ name: secret, raw: text(secret), method: 8 }]),
      zip([{ name: secret, local: { name: "other" } }]),
    ]) {
      expect((await failure(bytes)).message).not.toContain(secret);
    }
  });
});
