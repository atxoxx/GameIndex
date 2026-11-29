import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { installMseSafetyPatch, isValidMsePublicKey } from "./mseSafety";

interface TestEncryptor {
  wire: ReturnType<typeof makeWire>;
  ya: Uint8Array | null;
  S: Uint8Array | null;
  generateStepA1(): Uint8Array;
  generateStepB2(): Uint8Array;
  handleStepA1?: never;
  handleStepA2(data: Uint8Array): void;
  handleStepB1(data: Uint8Array): void;
  handleIncoming(): void;
  handleOutgoing(): void;
}

function makeWire() {
  return {
    destroyed: false,
    destroy: vi.fn(function (this: { destroyed: boolean }) {
      this.destroyed = true;
    }),
    emit: vi.fn(),
    _debug: vi.fn(),
    _parse: vi.fn(),
    _onHandshakeBuffer: vi.fn(),
    _push: vi.fn(),
  };
}

async function loadEncryptor(): Promise<new (wire: ReturnType<typeof makeWire>) => TestEncryptor> {
  await installMseSafetyPatch();
  const mseUrl = pathToFileURL(
    path.join(process.cwd(), "node_modules", "bittorrent-protocol", "mse.js"),
  ).href;
  const loaded = await import(/* @vite-ignore */ mseUrl) as {
    MessageStreamEncryptor: new (wire: ReturnType<typeof makeWire>) => TestEncryptor;
  };
  return loaded.MessageStreamEncryptor;
}

describe("BitTorrent MSE safety", () => {
  it("rejects malformed fixed-size DH public keys", () => {
    expect(isValidMsePublicKey(new Uint8Array(96))).toBe(false);
    const one = new Uint8Array(96);
    one[95] = 1;
    expect(isValidMsePublicKey(one)).toBe(false);
    expect(isValidMsePublicKey(new Uint8Array(95))).toBe(false);
    expect(isValidMsePublicKey(Buffer.alloc(96, 0xff))).toBe(false);
  });

  it("drops an incoming peer instead of throwing from generateStepB2", async () => {
    const Encryptor = await loadEncryptor();
    const wire = makeWire();
    const encryptor = new Encryptor(wire);
    encryptor.handleStepB1(Buffer.alloc(96, 0xff));

    expect(() => encryptor.generateStepB2()).not.toThrow();
    expect(encryptor.generateStepB2()).toHaveLength(0);
    expect(wire.destroy).toHaveBeenCalledOnce();
  });

  it("stops the incoming parser after an invalid key", async () => {
    const Encryptor = await loadEncryptor();
    const wire = makeWire();
    wire._parse.mockImplementation((size, callback) => {
      callback(size === 20 ? new Uint8Array(20) : new Uint8Array(76));
    });
    const encryptor = new Encryptor(wire);

    expect(() => encryptor.handleIncoming()).not.toThrow();
    expect(wire.destroy).toHaveBeenCalledOnce();
    expect(wire._push).not.toHaveBeenCalled();
  });

  it("stops the outgoing parser after an invalid key", async () => {
    const Encryptor = await loadEncryptor();
    const wire = makeWire();
    wire._parse.mockImplementation((size, callback) => {
      callback(size === 20 ? new Uint8Array(20) : new Uint8Array(76));
    });
    const encryptor = new Encryptor(wire);

    expect(() => encryptor.handleOutgoing()).not.toThrow();
    expect(wire.destroy).toHaveBeenCalledOnce();
    expect(wire._push).not.toHaveBeenCalled();
  });

  it("preserves valid Diffie-Hellman handshakes", async () => {
    const Encryptor = await loadEncryptor();
    const initiator = new Encryptor(makeWire());
    const responder = new Encryptor(makeWire());
    const step1 = initiator.generateStepA1();
    responder.handleStepB1(step1.slice(0, 96));
    const step2 = responder.generateStepB2();
    initiator.handleStepA2(step2.slice(0, 96));

    expect(step2.length).toBeGreaterThanOrEqual(96);
    expect(responder.S).not.toBeNull();
    expect(initiator.S).not.toBeNull();
    expect(Array.from(initiator.S!)).toEqual(Array.from(responder.S!));
  });
});
