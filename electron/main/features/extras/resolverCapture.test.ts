import { describe, expect, it } from "vitest";
import {
  CAPTURE_STATES,
  DEFAULT_MAX_CAPTURES,
  boundCaptureList,
  captureDedupeKey,
  classifyCapture,
  createCapture,
  deduplicateCaptures,
  extractCaptureFilename,
  extractCaptureUrlInfo,
  groupMultipartCaptures,
  isCapturableUrl,
  isPathInside,
  isPathStrictlyInside,
  isRetryEligible,
  markCaptureConfirmed,
  normalizeCaptureUrl,
  parseMultipartFilename,
  resolvePathInside,
  sanitizeCaptureFilename,
  transitionCapture,
  updateCaptureProgress,
  type CaptureState,
  type CreateCaptureInput,
  type ResolverCapture,
} from "./resolverCapture";

let captureSequence = 0;

function makeCapture(overrides: Partial<CreateCaptureInput> = {}): ResolverCapture {
  captureSequence += 1;
  return createCapture({
    id: `capture-${captureSequence}`,
    url: "https://example.com/files/Game.zip",
    createdAt: 100,
    ...overrides,
  });
}

function inState(
  capture: ResolverCapture,
  state: CaptureState,
  patch: Partial<ResolverCapture> = {},
): ResolverCapture {
  return { ...capture, state, ...patch };
}

describe("capture filename sanitization", () => {
  it("neutralizes Windows-invalid characters, controls, and excess whitespace", () => {
    expect(sanitizeCaptureFilename("  My:Game?*\u0000\nFile.zip  ")).toBe(
      "My_Game____File.zip",
    );
  });

  it("never returns a path component, parent reference, or all-dot name", () => {
    expect(sanitizeCaptureFilename("../../escape.exe")).toBe(".._.._escape.exe");
    expect(sanitizeCaptureFilename("..\\escape.exe")).toBe(".._escape.exe");
    expect(sanitizeCaptureFilename("..")).toBe("download.bin");
    expect(sanitizeCaptureFilename(" . . ")).toBe("download.bin");
    expect(sanitizeCaptureFilename("")).toBe("download.bin");
  });

  it("removes trailing dots/spaces and prefixes Windows device names", () => {
    expect(sanitizeCaptureFilename("report. ")).toBe("report");
    expect(sanitizeCaptureFilename("CON.txt")).toBe("_CON.txt");
    expect(sanitizeCaptureFilename("CON .txt")).toBe("_CON .txt");
    expect(sanitizeCaptureFilename("com¹.log")).toBe("_com¹.log");
    expect(sanitizeCaptureFilename("NUL")).toBe("_NUL");
  });

  it("preserves safe Unicode names", () => {
    expect(sanitizeCaptureFilename("Pokémon 第二章.rar")).toBe("Pokémon 第二章.rar");
  });

  it("bounds components to 255 characters while preserving compound extensions", () => {
    const result = sanitizeCaptureFilename(`${"a".repeat(400)}.tar.gz`);
    expect(result).toHaveLength(255);
    expect(result.endsWith(".tar.gz")).toBe(true);
  });
});

describe("capture classification and URL extraction", () => {
  it.each([
    "https://example.com/Game.ZIP?token=1",
    "https://example.com/Game.tar.gz",
    "https://example.com/Game.part01.rar",
    "https://example.com/Game.7z",
  ])("recognizes archive URL %s", (url) => {
    const result = classifyCapture(url);
    expect(result.kind).toBe("file");
    expect(result.recognized).toBe(true);
    expect(result.isArchive).toBe(true);
    expect(isCapturableUrl(url)).toBe(true);
  });

  it("decodes percent-encoded filenames and extensions", () => {
    expect(extractCaptureFilename("https://example.com/files/My%20Game.zip?x=1#top")).toBe(
      "My Game.zip",
    );
    expect(isCapturableUrl("https://example.com/files/My%20Game%2Ezip")).toBe(true);
  });

  it("flags executable packages and installers", () => {
    const result = classifyCapture("https://example.com/setup.exe");
    expect(result).toMatchObject({
      kind: "file",
      extension: ".exe",
      recognized: true,
      isExecutable: true,
    });
    expect(classifyCapture("https://example.com/game.apk").isExecutable).toBe(true);
  });

  it("flags ROM and console image extensions", () => {
    expect(classifyCapture("https://example.com/game.gba")).toMatchObject({
      recognized: true,
      isRom: true,
    });
    expect(classifyCapture("https://example.com/game.xci")).toMatchObject({
      isArchive: true,
      isRom: true,
    });
  });

  it("classifies torrents by URL, supplied filename, or MIME type", () => {
    expect(classifyCapture("https://example.com/files/Game.torrent?token=1").kind).toBe(
      "torrent",
    );
    expect(classifyCapture("https://example.com/download", "Game.TORRENT").kind).toBe(
      "torrent",
    );
    expect(
      classifyCapture("https://example.com/download", null, "application/x-bittorrent").kind,
    ).toBe("torrent");
  });

  it("classifies magnets case-insensitively and marks them replayable", () => {
    const result = classifyCapture("MAGNET:?xt=urn:btih:ABC&dn=Game");
    expect(result).toMatchObject({
      kind: "magnet",
      recognized: true,
      replayable: true,
    });
    expect(isCapturableUrl("magnet:?xt=urn:btih:ABC")).toBe(true);
  });

  it("recognizes extensionless download endpoints when a filename is supplied", () => {
    expect(isCapturableUrl("https://example.com/download?id=123", "Game.zip")).toBe(true);
    expect(isCapturableUrl("https://example.com/download?id=123", "Game.torrent")).toBe(true);
    expect(isCapturableUrl("https://example.com/Game.zip", "")).toBe(true);
    expect(isCapturableUrl("https://example.com/download?id=123", "readme.txt")).toBe(false);
    expect(isCapturableUrl("file:///C:/Game.zip", "Game.zip")).toBe(false);
  });

  it("does not discover ordinary pages, unsupported schemes, or opaque URLs", () => {
    expect(classifyCapture("https://example.com/page").recognized).toBe(false);
    expect(isCapturableUrl("https://example.com/page")).toBe(false);
    expect(isCapturableUrl("javascript:alert(1)")).toBe(false);
    expect(isCapturableUrl("blob:https://example.com/id")).toBe(false);
    expect(isCapturableUrl("data:application/zip;base64,AAAA")).toBe(false);
  });

  it("still classifies native blob/data downloads as files", () => {
    expect(classifyCapture("blob:https://example.com/id", "Game.zip")).toMatchObject({
      kind: "file",
      isArchive: true,
      replayable: false,
    });
    expect(classifyCapture("data:application/octet-stream", "setup.exe")).toMatchObject({
      kind: "file",
      isExecutable: true,
      replayable: false,
    });
  });

  it("extracts scheme, host, and filename while ignoring query and fragment", () => {
    expect(
      extractCaptureUrlInfo("https://user:pass@Example.COM:8443/files/Game.zip?q=1#part"),
    ).toEqual({
      url: "https://user:pass@Example.COM:8443/files/Game.zip?q=1#part",
      scheme: "https:",
      host: "example.com",
      filename: "Game.zip",
    });
  });

  it("extracts blob origins and magnet display names without throwing", () => {
    expect(extractCaptureUrlInfo("blob:https://example.com/id")).toMatchObject({
      scheme: "blob:",
      host: "example.com",
      filename: null,
    });
    expect(extractCaptureUrlInfo("magnet:?xt=urn:btih:ABC&dn=My%20Game")).toMatchObject({
      scheme: "magnet:",
      host: null,
      filename: "My Game",
    });
    expect(extractCaptureUrlInfo("data:text/plain,hello")).toMatchObject({
      scheme: "data:",
      host: null,
      filename: null,
    });
    expect(extractCaptureUrlInfo("blob:https://[invalid/id")).toMatchObject({
      scheme: "blob:",
      host: null,
      filename: null,
    });
    expect(extractCaptureUrlInfo("not a url")).toEqual({
      url: "not a url",
      scheme: null,
      host: null,
      filename: null,
    });
  });

  it("normalizes URL fragments, host case, and default ports for dedupe", () => {
    expect(normalizeCaptureUrl("HTTPS://EXAMPLE.COM:443/Game.zip?q=1#part")).toBe(
      "https://example.com/Game.zip?q=1",
    );
    expect(normalizeCaptureUrl("https://example.com/Game.zip?b=2&a=1")).toBe(
      "https://example.com/Game.zip?b=2&a=1",
    );
  });

  it("normalizes magnet topics independent of parameter order and display name", () => {
    expect(normalizeCaptureUrl("magnet:?dn=One&xt=urn:btih:ABC")).toBe(
      normalizeCaptureUrl("MAGNET:?xt=urn%3Abtih%3Aabc&dn=Two"),
    );
  });
});

describe("capture records and progress", () => {
  it("creates discovered links in available state with complete metadata", () => {
    const capture = makeCapture({
      id: "stable-id",
      url: "https://example.com/files/Game.zip?token=1",
      sourcePage: "https://example.com/page",
      expectedBytes: 100.9,
      receivedBytes: 20.8,
      mimeType: "application/zip",
    });

    expect(capture).toMatchObject({
      id: "stable-id",
      filename: "Game.zip",
      kind: "file",
      host: "example.com",
      scheme: "https:",
      mimeType: "application/zip",
      expectedBytes: 100,
      receivedBytes: 20,
      state: "available",
      confirmed: false,
      sourcePage: "https://example.com/page",
      tempPath: null,
      groupId: null,
      importedDownloadId: null,
      lastError: null,
      retryAvailable: true,
    });
  });

  it("creates native downloads directly in staging state", () => {
    const capture = makeCapture({
      initialState: "staging",
      filename: "../setup.exe",
      tempPath: "C:\\stage\\capture.tmp",
    });
    expect(capture.state).toBe("staging");
    expect(capture.filename).toBe(".._setup.exe");
    expect(capture.tempPath).toBe("C:\\stage\\capture.tmp");
  });

  it("normalizes invalid byte counts and permits an explicit unsafe retry override", () => {
    const capture = makeCapture({
      expectedBytes: Number.NaN,
      receivedBytes: -50,
      retryAvailable: false,
    });
    expect(capture.expectedBytes).toBe(0);
    expect(capture.receivedBytes).toBe(0);
    expect(capture.retryAvailable).toBe(false);
  });

  it("updates progress metadata without changing state or confirmation", () => {
    const original = inState(makeCapture({ initialState: "staging" }), "staging", {
      confirmed: true,
      updatedAt: 100,
    });
    const updated = updateCaptureProgress(original, {
      now: 200,
      receivedBytes: 75,
      expectedBytes: 100,
      mimeType: " application/octet-stream ",
      tempPath: " C:\\stage\\file.tmp ",
    });

    expect(updated).toMatchObject({
      state: "staging",
      confirmed: true,
      receivedBytes: 75,
      expectedBytes: 100,
      mimeType: "application/octet-stream",
      tempPath: "C:\\stage\\file.tmp",
      updatedAt: 200,
    });
    expect(original.receivedBytes).toBe(0);
  });

  it("can clear optional progress metadata with null", () => {
    const original = makeCapture({ mimeType: "application/zip", tempPath: "/tmp/file" });
    const updated = updateCaptureProgress(original, {
      now: 101,
      mimeType: null,
      tempPath: null,
    });
    expect(updated.mimeType).toBeNull();
    expect(updated.tempPath).toBeNull();
  });

  it("rejects missing stable IDs and URLs", () => {
    expect(() => makeCapture({ id: " " })).toThrow(/capture id/i);
    expect(() => makeCapture({ url: " " })).toThrow(/capture URL/i);
  });
});

describe("capture state transitions", () => {
  it("exports every lifecycle state including available", () => {
    expect(CAPTURE_STATES).toEqual([
      "available",
      "staging",
      "completed",
      "failed",
      "importing",
      "imported",
      "dismissed",
    ]);
  });

  it("confirms an available file and moves it to staging", () => {
    const available = makeCapture();
    const staging = transitionCapture(available, "staging", { now: 200 });
    expect(staging).toMatchObject({ state: "staging", confirmed: true, updatedAt: 200 });
    expect(available.state).toBe("available");
  });

  it("confirms an already-staging native download without changing state", () => {
    const staging = inState(makeCapture({ initialState: "staging" }), "staging", {
      confirmed: false,
      updatedAt: 100,
    });
    const confirmed = markCaptureConfirmed(staging, 200);
    expect(confirmed).toMatchObject({
      state: "staging",
      confirmed: true,
      updatedAt: 200,
    });
    expect(markCaptureConfirmed(confirmed, 300)).toBe(confirmed);
    expect(() => markCaptureConfirmed(makeCapture())).toThrow(/staging/i);
  });

  it("does not allow an available direct file to skip staging", () => {
    expect(() => transitionCapture(makeCapture(), "importing")).toThrow(/start staging/i);
  });

  it("hands off an available magnet directly to importing after confirmation", () => {
    const available = makeCapture({ url: "magnet:?xt=urn:btih:ABC" });
    expect(available.kind).toBe("magnet");
    const importing = transitionCapture(available, "importing", { now: 200 });
    expect(importing).toMatchObject({ state: "importing", confirmed: true });
  });

  it("stages an available torrent URL before handing it off", () => {
    const available = makeCapture({ url: "https://example.com/Game.torrent" });
    expect(available.kind).toBe("torrent");
    const staging = transitionCapture(available, "staging", { now: 200 });
    expect(staging).toMatchObject({ state: "staging", confirmed: true });
  });

  it("does not stage an available magnet as a direct file", () => {
    expect(() =>
      transitionCapture(makeCapture({ url: "magnet:?xt=urn:btih:ABC" }), "staging"),
    ).toThrow(/directly to importing/i);
  });

  it("moves staging to completed and then through confirmed import", () => {
    const staging = inState(makeCapture({ initialState: "staging" }), "staging", {
      confirmed: true,
    });
    const completed = transitionCapture(staging, "completed", { now: 200 });
    const importing = transitionCapture(completed, "importing", { now: 300 });
    const imported = transitionCapture(importing, "imported", {
      now: 400,
      importedDownloadId: "download-1",
    });

    expect(completed).toMatchObject({ state: "completed", confirmed: true });
    expect(importing).toMatchObject({ state: "importing", confirmed: true });
    expect(imported).toMatchObject({
      state: "imported",
      confirmed: true,
      importedDownloadId: "download-1",
      lastError: null,
    });
  });

  it("records import failures and allows safe retry", () => {
    const importing = inState(makeCapture(), "importing", { confirmed: true });
    const failed = transitionCapture(importing, "failed", {
      now: 200,
      error: "disk full",
    });
    expect(failed).toMatchObject({
      state: "failed",
      confirmed: true,
      lastError: "disk full",
    });
    const retrying = transitionCapture(failed, "staging", { now: 300 });
    expect(retrying).toMatchObject({
      state: "staging",
      confirmed: true,
      lastError: null,
    });
  });

  it("rejects retry for opaque or explicitly unsafe sources", () => {
    const opaque = inState(makeCapture({ url: "blob:https://example.com/id" }), "failed", {
      retryAvailable: false,
    });
    const unsafe = inState(makeCapture(), "failed", { retryAvailable: false });
    expect(() => transitionCapture(opaque, "staging")).toThrow(/not eligible/i);
    expect(() => transitionCapture(unsafe, "staging")).toThrow(/not eligible/i);
  });

  it("marks a previously unconfirmed native failure confirmed when the user retries", () => {
    const failed = inState(makeCapture({ initialState: "staging" }), "failed", {
      confirmed: false,
    });
    expect(transitionCapture(failed, "staging", { now: 300 }).confirmed).toBe(true);
  });

  it.each(["available", "staging", "completed", "failed", "importing"] as const)(
    "allows %s captures to be dismissed",
    (state) => {
      const capture = inState(makeCapture(), state);
      expect(transitionCapture(capture, "dismissed").state).toBe("dismissed");
    },
  );

  it("keeps imported captures terminal and makes repeated states idempotent", () => {
    const imported = inState(makeCapture(), "imported");
    expect(() => transitionCapture(imported, "dismissed")).toThrow(/invalid capture/i);
    expect(transitionCapture(imported, "imported")).toBe(imported);
    const dismissed = inState(makeCapture(), "dismissed");
    expect(transitionCapture(dismissed, "dismissed")).toBe(dismissed);
  });

  it("rejects lifecycle shortcuts", () => {
    expect(() => transitionCapture(makeCapture(), "completed")).toThrow(/invalid capture/i);
    expect(() =>
      transitionCapture(inState(makeCapture(), "completed"), "imported"),
    ).toThrow(/invalid capture/i);
  });
});

describe("retry eligibility", () => {
  it("allows failed HTTP and magnet captures only when marked replay-safe", () => {
    expect(isRetryEligible(inState(makeCapture(), "failed"))).toBe(true);
    expect(
      isRetryEligible(
        inState(makeCapture({ url: "magnet:?xt=urn:btih:ABC" }), "failed"),
      ),
    ).toBe(true);
    expect(isRetryEligible(inState(makeCapture(), "failed", { retryAvailable: false }))).toBe(
      false,
    );
  });

  it("rejects opaque URLs and non-failed states", () => {
    expect(
      isRetryEligible(inState(makeCapture({ url: "data:text/plain,hello" }), "failed")),
    ).toBe(false);
    expect(isRetryEligible(inState(makeCapture(), "completed"))).toBe(false);
  });
});

describe("capture deduplication", () => {
  it("merges repeated normalized URLs while preserving the original stable ID", () => {
    const available = makeCapture({
      id: "stable",
      url: "HTTPS://EXAMPLE.COM:443/Game.zip?token=1",
      createdAt: 100,
      expectedBytes: 100,
      receivedBytes: 10,
    });
    const staging = inState(
      makeCapture({
        id: "duplicate",
        url: "https://example.com/Game.zip?token=1#progress",
        createdAt: 50,
        expectedBytes: 200,
        receivedBytes: 75,
      }),
      "staging",
      { confirmed: true, updatedAt: 200 },
    );

    const result = deduplicateCaptures([available, staging]);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      id: "stable",
      url: available.url,
      state: "staging",
      confirmed: true,
      expectedBytes: 200,
      receivedBytes: 75,
      createdAt: 50,
      updatedAt: 200,
    });
    expect(available.state).toBe("available");
  });

  it("deduplicates magnets by infohash rather than display name", () => {
    const first = makeCapture({ url: "magnet:?xt=urn:btih:ABC&dn=One" });
    const second = makeCapture({ url: "MAGNET:?dn=Two&xt=urn%3Abtih%3Aabc" });
    expect(deduplicateCaptures([first, second])).toHaveLength(1);
  });

  it("does not merge distinct query strings, releases, or opaque blobs", () => {
    const first = makeCapture({ url: "https://example.com/Game.zip?token=one" });
    const second = makeCapture({ url: "https://example.com/Game.zip?token=two" });
    const blobOne = makeCapture({ url: "blob:https://example.com/one", filename: "Game.zip" });
    const blobTwo = makeCapture({ url: "blob:https://example.com/two", filename: "Game.zip" });
    expect(deduplicateCaptures([first, second, blobOne, blobTwo])).toHaveLength(4);
  });

  it("deduplicates a stable ID even if a later event reports a changed URL", () => {
    const first = makeCapture({ id: "same", url: "https://example.com/one.zip" });
    const second = makeCapture({ id: "same", url: "https://example.com/two.zip" });
    const result = deduplicateCaptures([first, second]);
    expect(result).toHaveLength(1);
    expect(result[0].url).toBe(first.url);
  });

  it("keeps dismissal authoritative over a delayed duplicate event", () => {
    const dismissed = inState(makeCapture(), "dismissed", { updatedAt: 100 });
    const completed = inState(makeCapture(), "completed", { updatedAt: 200 });
    expect(deduplicateCaptures([dismissed, completed])[0].state).toBe("dismissed");
  });

  it("uses capture IDs rather than large data URLs as dedupe keys", () => {
    const capture = makeCapture({ id: "data-1", url: "data:text/plain,hello" });
    expect(captureDedupeKey(capture)).toBe("id:data-1");
  });
});

describe("bounded capture lists", () => {
  it("returns a copy without evicting when within the limit", () => {
    const captures = [makeCapture(), makeCapture()];
    const result = boundCaptureList(captures, 2);
    expect(result).toEqual(captures);
    expect(result).not.toBe(captures);
  });

  it("evicts dismissed items before active or awaiting-confirmation captures", () => {
    const dismissed = inState(makeCapture(), "dismissed", { updatedAt: 1 });
    const available = makeCapture();
    const staging = inState(makeCapture({ initialState: "staging" }), "staging");
    const result = boundCaptureList([dismissed, available, staging], 2);
    expect(result.map((capture) => capture.id)).toEqual([available.id, staging.id]);
  });

  it("evicts the oldest terminal item and preserves surviving input order", () => {
    const oldFailed = inState(makeCapture(), "failed", { updatedAt: 1 });
    const active = inState(makeCapture({ initialState: "staging" }), "staging");
    const newImported = inState(makeCapture(), "imported", { updatedAt: 300 });
    const result = boundCaptureList([oldFailed, active, newImported], 2);
    expect(result.map((capture) => capture.id)).toEqual([active.id, newImported.id]);
  });

  it("normalizes invalid limits and exposes a finite default bound", () => {
    expect(DEFAULT_MAX_CAPTURES).toBeGreaterThan(0);
    expect(boundCaptureList([makeCapture(), makeCapture()], 0)).toHaveLength(1);
    expect(boundCaptureList([makeCapture(), makeCapture()], Number.NaN)).toHaveLength(2);
  });
});

describe("multipart parsing and grouping", () => {
  it.each([
    ["Game.part01.rar", { baseFilename: "Game", partNumber: 1, family: "part-rar" }],
    ["Game.PART2.RAR", { baseFilename: "Game", partNumber: 2, family: "part-rar" }],
    ["Game.001", { baseFilename: "Game", partNumber: 1, family: "numeric" }],
    ["Game.z02", { baseFilename: "Game", partNumber: 2, family: "z" }],
    ["Game.r003", { baseFilename: "Game", partNumber: 3, family: "r" }],
  ] as const)("parses %s", (filename, expected) => {
    expect(parseMultipartFilename(filename)).toEqual(expected);
  });

  it.each(["Game.rar", "Game.part01.zip", "Game.01", "Game.z1", "Game.r1234", "Game.1a"])(
    "does not guess at near-match %s",
    (filename) => {
      expect(parseMultipartFilename(filename)).toBeNull();
    },
  );

  it("rejects part numbers outside the safe integer range", () => {
    expect(parseMultipartFilename(`Game.part${"9".repeat(400)}.rar`)).toBeNull();
  });

  it("groups part01.rar volumes in numeric order regardless of discovery order", () => {
    const part3 = makeCapture({
      url: "https://example.com/files/Game.part03.rar",
      filename: "Game.part03.rar",
    });
    const part1 = makeCapture({
      url: "https://example.com/files/Game.part01.rar",
      filename: "Game.part01.rar",
    });
    const part2 = makeCapture({
      url: "https://example.com/files/Game.part2.rar",
      filename: "Game.part2.rar",
    });

    const result = groupMultipartCaptures([part3, part1, part2]);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0].partNumbers).toEqual([1, 2, 3]);
    expect(result.groups[0].captures.map((capture) => capture.filename)).toEqual([
      "Game.part01.rar",
      "Game.part2.rar",
      "Game.part03.rar",
    ]);
    expect(new Set(result.captures.map((capture) => capture.groupId)).size).toBe(1);
  });

  it("groups .NNN, .zNN, and .rNN families and preserves numeric order", () => {
    const captures = [
      makeCapture({ url: "https://example.com/Game.003", filename: "Game.003" }),
      makeCapture({ url: "https://example.com/Game.002", filename: "Game.002" }),
      makeCapture({ url: "https://example.com/Game.z03", filename: "Game.z03" }),
      makeCapture({ url: "https://example.com/Game.z02", filename: "Game.z02" }),
      makeCapture({ url: "https://example.com/Game.r03", filename: "Game.r03" }),
      makeCapture({ url: "https://example.com/Game.r02", filename: "Game.r02" }),
    ];
    const result = groupMultipartCaptures(captures);
    expect(result.groups).toHaveLength(3);
    expect(result.groups.every((group) => group.partNumbers[0] === 2)).toBe(true);
    expect(result.groups.every((group) => group.partNumbers[1] === 3)).toBe(true);
    expect(new Set(result.groups.map((group) => group.family))).toEqual(
      new Set(["numeric", "z", "r"]),
    );
  });

  it("does not merge different hosts, directories, releases, or suffix families", () => {
    const captures = [
      makeCapture({ url: "https://one.example/files/Game.001", filename: "Game.001" }),
      makeCapture({ url: "https://two.example/files/Game.002", filename: "Game.002" }),
      makeCapture({ url: "https://one.example/other/Game.003", filename: "Game.003" }),
      makeCapture({ url: "https://one.example/files/Game.004", filename: "Game.004" }),
      makeCapture({ url: "https://one.example/files/GameDemo.005", filename: "GameDemo.005" }),
      makeCapture({ url: "https://one.example/files/Game.part06.rar", filename: "Game.part06.rar" }),
      makeCapture({ url: "https://one.example/files/Game.part07.rar", filename: "Game.part07.rar" }),
    ];
    const result = groupMultipartCaptures(captures);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0].family).toBe("part-rar");
    expect(result.groups[0].captures.map((capture) => capture.filename)).toEqual([
      "Game.part06.rar",
      "Game.part07.rar",
    ]);
  });

  it("splits numeric gaps and leaves singleton volumes ungrouped", () => {
    const captures = [1, 2, 4, 5, 8].map((part) =>
      makeCapture({
        url: `https://example.com/files/Game.${String(part).padStart(3, "0")}`,
        filename: `Game.${String(part).padStart(3, "0")}`,
      }),
    );
    const result = groupMultipartCaptures(captures);
    expect(result.groups.map((group) => group.partNumbers)).toEqual([[1, 2], [4, 5]]);
    expect(result.captures[4].groupId).toBeNull();
  });

  it("clears stale group IDs and produces deterministic IDs when input is reordered", () => {
    const part1 = makeCapture({
      url: "https://example.com/Game.001",
      filename: "Game.001",
      groupId: "stale",
    });
    const part2 = makeCapture({
      url: "https://example.com/Game.002",
      filename: "Game.002",
    });
    const single = makeCapture({
      url: "https://example.com/Other.001",
      filename: "Other.001",
      groupId: "stale",
    });
    const forward = groupMultipartCaptures([part1, part2, single]);
    const reverse = groupMultipartCaptures([single, part2, part1]);
    expect(forward.groups[0].id).toBe(reverse.groups[0].id);
    expect(forward.captures.find((capture) => capture.id === single.id)?.groupId).toBeNull();
  });
});

describe("main-process path containment", () => {
  const windows = { platform: "win32" } as const;
  const posix = { platform: "posix" } as const;

  it("accepts Windows descendants case-insensitively and rejects the root as a file", () => {
    expect(isPathInside("C:\\Stage", "c:\\stage\\capture.tmp", windows)).toBe(true);
    expect(isPathStrictlyInside("C:\\Stage", "C:\\Stage", windows)).toBe(false);
    expect(isPathStrictlyInside("C:\\Stage", "C:\\Stage\\capture.tmp", windows)).toBe(true);
  });

  it("rejects Windows traversal, sibling prefixes, other drives, and UNC shares", () => {
    expect(isPathInside("C:\\Stage", "C:\\Stage\\..\\secret.tmp", windows)).toBe(false);
    expect(isPathInside("C:\\Stage", "C:\\Stage-evil\\file.tmp", windows)).toBe(false);
    expect(isPathInside("C:\\Stage", "D:\\Stage\\file.tmp", windows)).toBe(false);
    expect(isPathInside("\\\\server\\share\\stage", "\\\\server\\other\\file", windows)).toBe(
      false,
    );
    expect(
      isPathInside("\\\\server\\share\\stage", "\\\\SERVER\\SHARE\\stage\\file", windows),
    ).toBe(true);
  });

  it("resolves relative candidates against the root", () => {
    expect(isPathInside("C:\\Stage", "nested\\file.tmp", windows)).toBe(true);
    expect(isPathInside("C:\\Stage", "..\\file.tmp", windows)).toBe(false);
    expect(resolvePathInside("C:\\Stage", "nested\\file.tmp", windows)).toBe(
      "C:\\Stage\\nested\\file.tmp",
    );
  });

  it("honors POSIX case sensitivity and traversal rules", () => {
    expect(isPathInside("/stage", "/stage/file.tmp", posix)).toBe(true);
    expect(isPathInside("/stage", "/Stage/file.tmp", posix)).toBe(false);
    expect(isPathInside("/stage", "/stage/../secret", posix)).toBe(false);
    expect(isPathInside("/stage", "/stage-evil/file", posix)).toBe(false);
    expect(isPathInside("/stage", "/stage/file", { ...posix, caseSensitive: false })).toBe(
      true,
    );
  });

  it("treats backslashes as ordinary POSIX filename characters", () => {
    expect(isPathInside("/stage", "/stage/dir\\file.tmp", posix)).toBe(true);
    expect(isPathInside("/stage", "/stage\\file.tmp", posix)).toBe(false);
  });

  it("fails closed for empty paths and NUL bytes", () => {
    expect(isPathInside("", "/stage/file", posix)).toBe(false);
    expect(isPathInside("/stage", "", posix)).toBe(false);
    expect(isPathInside("/stage", "/stage/file\0.tmp", posix)).toBe(false);
    expect(resolvePathInside("/stage", "../secret", posix)).toBeNull();
  });
});
