import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readDocumentRow: vi.fn(),
  writeDocumentJson: vi.fn(),
  isEncryptionAvailable: vi.fn(),
  encryptString: vi.fn(),
  decryptString: vi.fn(),
}));

vi.mock("electron", () => ({
  safeStorage: {
    isEncryptionAvailable: mocks.isEncryptionAvailable,
    encryptString: mocks.encryptString,
    decryptString: mocks.decryptString,
  },
}));

vi.mock("../../state/db/documents", () => ({
  deleteDocument: vi.fn(),
  readDocumentRow: mocks.readDocumentRow,
  readDocumentText: vi.fn(),
  writeDocumentJson: mocks.writeDocumentJson,
  writeDocumentText: vi.fn(),
}));

vi.mock("../../lib/paths", () => ({
  userDataPath: (name: string) => `C:\\temp\\${name}`,
}));

import { getNostrPrivkey, setNostrPrivkey } from "./store";

const PRIVATE_KEY = "a".repeat(64);
const CIPHERTEXT = Buffer.from("ciphertext").toString("base64");

function storedDocument(value: unknown): string {
  return JSON.stringify({ nostrPrivkey: value });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.readDocumentRow.mockReturnValue(null);
  mocks.writeDocumentJson.mockImplementation(() => undefined);
  mocks.isEncryptionAvailable.mockReturnValue(true);
  mocks.encryptString.mockReturnValue(Buffer.from("ciphertext"));
  mocks.decryptString.mockReturnValue(PRIVATE_KEY);
});

describe("getNostrPrivkey", () => {
  it("reports a genuinely absent identity as missing", () => {
    expect(getNostrPrivkey()).toEqual({ status: "missing" });
    expect(mocks.decryptString).not.toHaveBeenCalled();
  });

  it("decrypts a safeStorage-backed identity", () => {
    mocks.readDocumentRow.mockReturnValue(storedDocument(`enc:v1:${CIPHERTEXT}`));

    expect(getNostrPrivkey()).toEqual({ status: "ok", privateKey: PRIVATE_KEY });
    expect(mocks.decryptString).toHaveBeenCalledWith(Buffer.from(CIPHERTEXT, "base64"));
  });

  it("keeps legacy plaintext identities readable", () => {
    mocks.readDocumentRow.mockReturnValue(storedDocument(PRIVATE_KEY));

    expect(getNostrPrivkey()).toEqual({ status: "ok", privateKey: PRIVATE_KEY });
    expect(mocks.decryptString).not.toHaveBeenCalled();
  });

  it("reports database read failures as errors", () => {
    mocks.readDocumentRow.mockImplementation(() => {
      throw new Error("database locked");
    });

    expect(getNostrPrivkey()).toEqual({ status: "error", error: "database locked" });
  });

  it.each([
    ["invalid JSON", "{not-json"],
    ["a non-object document", "null"],
    ["a missing key field", JSON.stringify({})],
    ["an invalid key field", storedDocument(42)],
    ["an empty key field", storedDocument("")],
    ["an invalid plaintext key", storedDocument("not-a-key")],
  ])("reports %s as an error instead of missing", (_label, raw) => {
    mocks.readDocumentRow.mockReturnValue(raw);

    expect(getNostrPrivkey()).toMatchObject({ status: "error" });
    expect(mocks.decryptString).not.toHaveBeenCalled();
  });

  it("reports decrypt failures as errors", () => {
    mocks.readDocumentRow.mockReturnValue(storedDocument(`enc:v1:${CIPHERTEXT}`));
    mocks.decryptString.mockImplementation(() => {
      throw new Error("keychain locked");
    });

    expect(getNostrPrivkey()).toEqual({ status: "error", error: "keychain locked" });
  });

  it("reports invalid decrypted material as an error", () => {
    mocks.readDocumentRow.mockReturnValue(storedDocument(`enc:v1:${CIPHERTEXT}`));
    mocks.decryptString.mockReturnValue("not-a-key");

    expect(getNostrPrivkey()).toMatchObject({ status: "error" });
  });
});

describe("setNostrPrivkey", () => {
  it("encrypts with safeStorage before writing", () => {
    expect(setNostrPrivkey(PRIVATE_KEY)).toEqual({ status: "ok" });
    expect(mocks.encryptString).toHaveBeenCalledWith(PRIVATE_KEY);
    expect(mocks.writeDocumentJson).toHaveBeenCalledWith("kv", "friends-secrets", {
      nostrPrivkey: `enc:v1:${CIPHERTEXT}`,
    });
  });

  it("does not fall back to plaintext when encryption is unavailable", () => {
    mocks.isEncryptionAvailable.mockReturnValue(false);

    expect(setNostrPrivkey(PRIVATE_KEY)).toMatchObject({ status: "error" });
    expect(mocks.encryptString).not.toHaveBeenCalled();
    expect(mocks.writeDocumentJson).not.toHaveBeenCalled();
  });

  it("reports encryption failures without writing", () => {
    mocks.encryptString.mockImplementation(() => {
      throw new Error("keychain locked");
    });

    expect(setNostrPrivkey(PRIVATE_KEY)).toEqual({ status: "error", error: "keychain locked" });
    expect(mocks.writeDocumentJson).not.toHaveBeenCalled();
  });

  it("reports write failures without a plaintext fallback", () => {
    mocks.writeDocumentJson.mockImplementation(() => {
      throw new Error("disk full");
    });

    expect(setNostrPrivkey(PRIVATE_KEY)).toEqual({ status: "error", error: "disk full" });
    expect(mocks.writeDocumentJson).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed private keys", () => {
    expect(setNostrPrivkey("not-a-key")).toMatchObject({ status: "error" });
    expect(mocks.encryptString).not.toHaveBeenCalled();
    expect(mocks.writeDocumentJson).not.toHaveBeenCalled();
  });
});
