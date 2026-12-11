// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  parseAsarPackageVersion,
  parseElfBuildId,
  parsePlistVersion,
  scoreExeCandidate,
} from "./versionDetect";

function buildXmlPlist(entries: ReadonlyArray<readonly [string, string]>): string {
  const body = entries
    .map(([key, value]) => `    <key>${key}</key><string>${value}</string>`)
    .join("\n");
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" ` +
      `"http://www.apple.com/DTDs/PropertyList-1.0.dtd">`,
    `<plist version="1.0">`,
    `<dict>`,
    body,
    `</dict>`,
    `</plist>`,
  ].join("\n");
}

/**
 * Minimal valid `bplist00`: one-object dictionary mapping
 * CFBundleShortVersionString to the given version string.
 * Object table order is dict, key, value; refs are 1 byte, offsets 1 byte.
 * The key is 26 chars, so it uses the extended-length ASCII string form
 * (0x5F followed by a 1-byte int object holding the length).
 */
function buildBinaryPlistFixture(version: string): Buffer {
  const asciiObject = (text: string): Buffer => {
    const bytes = Buffer.from(text, "ascii");
    if (bytes.length < 0x0f) {
      return Buffer.concat([Buffer.from([0x50 | bytes.length]), bytes]);
    }
    return Buffer.concat([Buffer.from([0x5f, 0x10, bytes.length]), bytes]);
  };

  const header = Buffer.from("bplist00", "ascii");
  const dict = Buffer.from([0xd1, 1, 2]);
  const keyObject = asciiObject("CFBundleShortVersionString");
  const valueObject = asciiObject(version);

  const keyOffset = header.length + dict.length;
  const valueOffset = keyOffset + keyObject.length;
  const offsetTableStart = valueOffset + valueObject.length;

  const trailer = Buffer.alloc(32);
  trailer[6] = 1; // offsetIntSize
  trailer[7] = 1; // objectRefSize
  trailer.writeBigUInt64BE(BigInt(3), 8); // numObjects
  trailer.writeBigUInt64BE(BigInt(0), 16); // topObject
  trailer.writeBigUInt64BE(BigInt(offsetTableStart), 24);

  return Buffer.concat([
    header,
    dict,
    keyObject,
    valueObject,
    Buffer.from([header.length, keyOffset, valueOffset]),
    trailer,
  ]);
}

const BUILD_ID_HEX = "0123456789abcdeffedcba9876543210deadbeef";
// ELF program header types: PT_LOAD = 1, PT_NOTE = 4, NT_GNU_BUILD_ID = 3.
const PT_LOAD = 1;
const PT_NOTE = 4;

/**
 * Minimal ELF64 little-endian executable: one program header describing a
 * PT_NOTE segment holding a GNU build-id note ("GNU\0" name, type 3).
 */
function buildElf64Fixture(buildIdHex = BUILD_ID_HEX, phdrType = PT_NOTE): Buffer {
  const buildId = Buffer.from(buildIdHex, "hex");
  const ehdrSize = 64;
  const phdrSize = 56;
  const noteOffset = ehdrSize + phdrSize;
  const descPaddedSize = Math.ceil(buildId.length / 4) * 4;
  const noteSize = 12 + 4 + descPaddedSize; // Elf64_Nhdr + "GNU\0" + desc

  const buf = Buffer.alloc(noteOffset + noteSize);

  // e_ident
  buf[0] = 0x7f;
  buf.write("ELF", 1, "ascii");
  buf[4] = 2; // EI_CLASS: ELFCLASS64
  buf[5] = 1; // EI_DATA: little-endian
  buf[6] = 1; // EI_VERSION
  // e_type = ET_DYN, e_machine = EM_X86_64, e_version = 1
  buf.writeUInt16LE(3, 16);
  buf.writeUInt16LE(0x3e, 18);
  buf.writeUInt32LE(1, 20);
  buf.writeBigUInt64LE(BigInt(0), 24); // e_entry
  buf.writeBigUInt64LE(BigInt(ehdrSize), 32); // e_phoff
  buf.writeBigUInt64LE(BigInt(0), 40); // e_shoff
  buf.writeUInt32LE(0, 48); // e_flags
  buf.writeUInt16LE(ehdrSize, 52); // e_ehsize
  buf.writeUInt16LE(phdrSize, 54); // e_phentsize
  buf.writeUInt16LE(1, 56); // e_phnum
  buf.writeUInt16LE(64, 58); // e_shentsize
  buf.writeUInt16LE(0, 60); // e_shnum
  buf.writeUInt16LE(0, 62); // e_shstrndx

  // Program header
  buf.writeUInt32LE(phdrType, ehdrSize);
  buf.writeUInt32LE(4, ehdrSize + 4); // p_flags: R
  buf.writeBigUInt64LE(BigInt(noteOffset), ehdrSize + 8); // p_offset
  buf.writeBigUInt64LE(BigInt(0), ehdrSize + 16); // p_vaddr
  buf.writeBigUInt64LE(BigInt(0), ehdrSize + 24); // p_paddr
  buf.writeBigUInt64LE(BigInt(noteSize), ehdrSize + 32); // p_filesz
  buf.writeBigUInt64LE(BigInt(noteSize), ehdrSize + 40); // p_memsz
  buf.writeBigUInt64LE(BigInt(4), ehdrSize + 48); // p_align

  // Note: namesz (incl. NUL) = 4, descsz = build-id length, type = 3
  buf.writeUInt32LE(4, noteOffset);
  buf.writeUInt32LE(buildId.length, noteOffset + 4);
  buf.writeUInt32LE(3, noteOffset + 8);
  buf.write("GNU", noteOffset + 12, "ascii");
  buf[noteOffset + 15] = 0;
  buildId.copy(buf, noteOffset + 16);

  return buf;
}

function buildAsarFixture(
  options: {
    packageJsonContent?: string;
    includePackageJson?: boolean;
    headerJsonOverride?: string;
  } = {},
): Buffer {
  const includePackageJson = options.includePackageJson !== false;
  const content = Buffer.from(
    options.packageJsonContent ??
      JSON.stringify({ name: "test-game", version: "3.2.1" }),
    "utf8",
  );
  const headerJson =
    options.headerJsonOverride ??
    JSON.stringify({
      files: includePackageJson
        ? { "package.json": { size: content.length, offset: 0 } }
        : {},
    });
  // Pad the header JSON with trailing spaces to a 4-byte boundary so its
  // length is already pickle-aligned (JSON.parse ignores trailing spaces).
  const headerJsonText = headerJson.padEnd(
    Math.ceil(headerJson.length / 4) * 4,
    " ",
  );
  const headerJsonBuf = Buffer.from(headerJsonText, "utf8");

  // Header pickle: uint32 payload size, uint32 string length, string bytes.
  const headerPickle = Buffer.alloc(8 + headerJsonBuf.length);
  headerPickle.writeUInt32LE(4 + headerJsonBuf.length, 0);
  headerPickle.writeUInt32LE(headerJsonBuf.length, 4);
  headerJsonBuf.copy(headerPickle, 8);

  // Size pickle: uint32 payload size (= 4), uint32 header pickle length.
  const sizePickle = Buffer.alloc(8);
  sizePickle.writeUInt32LE(4, 0);
  sizePickle.writeUInt32LE(headerPickle.length, 4);

  const payload =
    !includePackageJson && !options.headerJsonOverride ? Buffer.alloc(0) : content;
  return Buffer.concat([sizePickle, headerPickle, payload]);
}

describe("parsePlistVersion", () => {
  it("extracts CFBundleShortVersionString from an XML plist string", () => {
    const xml = buildXmlPlist([
      ["CFBundleName", "Test Game"],
      ["CFBundleVersion", "999"],
      ["CFBundleShortVersionString", "1.4.2"],
    ]);

    expect(parsePlistVersion(xml)).toBe("1.4.2");
  });

  it("accepts a Buffer holding an XML plist", () => {
    const xml = buildXmlPlist([
      ["CFBundleShortVersionString", "2.0.1"],
      ["CFBundleVersion", "42"],
    ]);

    expect(parsePlistVersion(Buffer.from(xml, "utf8"))).toBe("2.0.1");
  });

  it("extracts CFBundleShortVersionString from a binary plist", () => {
    expect(parsePlistVersion(buildBinaryPlistFixture("2.3.4"))).toBe("2.3.4");
  });

  it("returns null when the key is missing", () => {
    const xml = buildXmlPlist([
      ["CFBundleName", "Test Game"],
      ["CFBundleVersion", "42"],
    ]);

    expect(parsePlistVersion(xml)).toBeNull();
  });

  it("returns null for empty or non-plist content", () => {
    expect(parsePlistVersion("")).toBeNull();
    expect(parsePlistVersion(Buffer.from("not a plist at all"))).toBeNull();
  });
});

describe("parseElfBuildId", () => {
  it("extracts the GNU build-id note as hex from an ELF64 binary", () => {
    expect(parseElfBuildId(buildElf64Fixture())).toBe(BUILD_ID_HEX);
  });

  it("returns null for garbage and empty buffers", () => {
    expect(parseElfBuildId(Buffer.alloc(0))).toBeNull();
    expect(parseElfBuildId(Buffer.from("MZ this is not an ELF file"))).toBeNull();
    expect(parseElfBuildId(Buffer.from("hello world, definitely not ELF"))).toBeNull();
  });

  it("returns null for a truncated ELF", () => {
    const fixture = buildElf64Fixture();
    expect(parseElfBuildId(fixture.subarray(0, 40))).toBeNull();
    expect(parseElfBuildId(fixture.subarray(0, 100))).toBeNull();
  });

  it("returns null when there is no PT_NOTE segment", () => {
    expect(parseElfBuildId(buildElf64Fixture(BUILD_ID_HEX, PT_LOAD))).toBeNull();
  });
});

describe("parseAsarPackageVersion", () => {
  it("reads the version from the package.json entry", () => {
    expect(parseAsarPackageVersion(buildAsarFixture())).toBe("3.2.1");
    expect(
      parseAsarPackageVersion(
        buildAsarFixture({
          packageJsonContent: JSON.stringify({ name: "other", version: "0.9.5" }),
        }),
      ),
    ).toBe("0.9.5");
  });

  it("returns null when package.json is absent from the header", () => {
    expect(
      parseAsarPackageVersion(buildAsarFixture({ includePackageJson: false })),
    ).toBeNull();
  });

  it("returns null when package.json has no version field", () => {
    expect(
      parseAsarPackageVersion(
        buildAsarFixture({
          packageJsonContent: JSON.stringify({ name: "test-game" }),
        }),
      ),
    ).toBeNull();
  });

  it("returns null for malformed or truncated archives", () => {
    expect(parseAsarPackageVersion(Buffer.from("not an asar archive"))).toBeNull();
    expect(
      parseAsarPackageVersion(
        buildAsarFixture({ headerJsonOverride: "{not-json" }),
      ),
    ).toBeNull();
    expect(parseAsarPackageVersion(buildAsarFixture().subarray(0, 16))).toBeNull();
  });
});

describe("scoreExeCandidate", () => {
  it("ranks a game-named large exe above an unrelated small helper", () => {
    const gameExe = scoreExeCandidate({
      fileName: "Stellar Odyssey.exe",
      gameName: "Stellar Odyssey",
      size: 480_000_000,
    });
    const helper = scoreExeCandidate({
      fileName: "crashpad_handler.exe",
      gameName: "Stellar Odyssey",
      size: 150_000,
    });

    expect(gameExe).toBeGreaterThan(helper);
  });

  it("rewards filename similarity at equal size", () => {
    const size = 50_000_000;
    const named = scoreExeCandidate({
      fileName: "Stellar Odyssey.exe",
      gameName: "Stellar Odyssey",
      size,
    });
    const unrelated = scoreExeCandidate({
      fileName: "unrelated.exe",
      gameName: "Stellar Odyssey",
      size,
    });

    expect(named).toBeGreaterThan(unrelated);
  });

  it("matches filenames case-insensitively", () => {
    const size = 50_000_000;
    const upper = scoreExeCandidate({
      fileName: "STELLAR ODYSSEY.EXE",
      gameName: "Stellar Odyssey",
      size,
    });
    const unrelated = scoreExeCandidate({
      fileName: "unrelated.exe",
      gameName: "Stellar Odyssey",
      size,
    });

    expect(upper).toBeGreaterThan(unrelated);
  });

  it("rewards size at equal name similarity", () => {
    const large = scoreExeCandidate({
      fileName: "launcher.exe",
      gameName: "Stellar Odyssey",
      size: 400_000_000,
    });
    const small = scoreExeCandidate({
      fileName: "launcher.exe",
      gameName: "Stellar Odyssey",
      size: 20_000,
    });

    expect(large).toBeGreaterThan(small);
  });

  it("still ranks by size when no game name is given", () => {
    const large = scoreExeCandidate({ fileName: "game.exe", size: 400_000_000 });
    const small = scoreExeCandidate({ fileName: "game.exe", size: 20_000 });

    expect(large).toBeGreaterThan(small);
  });

  it("boosts a candidate whose product name matches the game", () => {
    const base = {
      fileName: "game.exe",
      gameName: "Stellar Odyssey",
      size: 50_000_000,
    };
    const matched = scoreExeCandidate({ ...base, productName: "Stellar Odyssey" });
    const noProduct = scoreExeCandidate({ ...base, productName: null });
    const mismatched = scoreExeCandidate({ ...base, productName: "Other Game" });

    expect(matched).toBeGreaterThan(noProduct);
    expect(matched).toBeGreaterThan(mismatched);
  });
});
