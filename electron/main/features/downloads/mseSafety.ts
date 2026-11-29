import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

interface MseWire {
  destroyed?: boolean;
  destroy(): void;
  emit(event: string): void;
  _debug(...args: unknown[]): void;
  _parse(size: number, callback: (buffer: Uint8Array) => void): void;
  _onHandshakeBuffer(buffer: Uint8Array): void;
  _push(buffer: Uint8Array): void;
}

interface MseEncryptor {
  wire: MseWire;
  ya: Uint8Array | null;
  state: string;
  S: Uint8Array | null;
  encryptionMethod: number | null;
  cryptoHandshakeDone: boolean;
  _detectHandshakeOrPe(
    onHandshake: (buffer: Uint8Array) => void,
    onPe: (prefix: Uint8Array) => void,
  ): void;
  handleStepB1(data: Uint8Array): void;
  handleStepA2(data: Uint8Array): void;
  generateStepB2(): Uint8Array;
  handleIncoming(): void;
  handleOutgoing(): void;
  _handlePe3(): void;
  _advanceEncryption(): void;
}

type MsePrototype = Omit<MseEncryptor, "wire" | "ya" | "state" | "S">;

const PATCHED = Symbol.for("gameindex.bittorrent-mse-safety");
const DH_KEY_BYTES = 96;

/** MSE uses a fixed 768-bit DH public key. Reject obvious invalid values early. */
export function isValidMsePublicKey(value: unknown): value is Uint8Array {
  if (!(value instanceof Uint8Array) || value.length !== DH_KEY_BYTES) return false;
  let hasNonZero = false;
  let isOne = true;
  for (let index = 0; index < value.length; index += 1) {
    const byte = value[index];
    if (byte !== 0) hasNonZero = true;
    if (byte !== (index === value.length - 1 ? 1 : 0)) isOne = false;
  }
  return hasNonZero && !isOne;
}

function isInvalidKeyError(error: unknown): boolean {
  return error instanceof RangeError && /key/i.test(error.message);
}

function dropInvalidPeer(encryptor: MseEncryptor): void {
  if (!encryptor.wire || encryptor.wire.destroyed) return;
  encryptor.wire._debug("PE: dropped peer with an invalid Diffie-Hellman public key");
  encryptor.wire.destroy();
}

function joinKey(prefix: Uint8Array, suffix: Uint8Array): Uint8Array {
  const key = new Uint8Array(DH_KEY_BYTES);
  key.set(prefix, 0);
  key.set(suffix, prefix.length);
  return key;
}

let patchPromise: Promise<void> | null = null;

async function patchMse(): Promise<void> {
  const require = createRequire(import.meta.url);
  const roots = require.resolve.paths("bittorrent-protocol") ?? [];
  const msePath = roots
    .map((root) => path.join(root, "bittorrent-protocol", "mse.js"))
    .find((candidate) => fs.existsSync(candidate));
  if (!msePath) throw new Error("bittorrent-protocol MSE module was not found");
  const mseUrl = pathToFileURL(msePath).href;
  const loaded = await import(/* @vite-ignore */ mseUrl) as {
    MessageStreamEncryptor?: new (...args: never[]) => MseEncryptor;
  };
  const Encryptor = loaded.MessageStreamEncryptor;
  if (!Encryptor) throw new Error("bittorrent-protocol did not export MessageStreamEncryptor");

  const prototype = Encryptor.prototype as MsePrototype & { [PATCHED]?: boolean };
  if (prototype[PATCHED]) return;
  const generateStepB2 = prototype.generateStepB2;
  const handleStepA2 = prototype.handleStepA2;

  prototype.generateStepB2 = function (this: MseEncryptor): Uint8Array {
    if (!isValidMsePublicKey(this.ya)) {
      dropInvalidPeer(this);
      return new Uint8Array();
    }
    try {
      return generateStepB2.call(this);
    } catch (error) {
      if (!isInvalidKeyError(error)) throw error;
      dropInvalidPeer(this);
      return new Uint8Array();
    }
  };

  prototype.handleStepA2 = function (this: MseEncryptor, data: Uint8Array): void {
    const key = data.slice(0, DH_KEY_BYTES);
    if (!isValidMsePublicKey(key)) {
      dropInvalidPeer(this);
      return;
    }
    try {
      handleStepA2.call(this, data);
    } catch (error) {
      if (!isInvalidKeyError(error)) throw error;
      dropInvalidPeer(this);
    }
  };

  // The dependency invokes the methods above from asynchronous stream callbacks
  // without a try/catch. Mirror those callbacks so a rejected key stops parsing
  // instead of allowing the RangeError to escape as an uncaught main-process error.
  prototype.handleIncoming = function (this: MseEncryptor): void {
    this._detectHandshakeOrPe(
      (handshake) => this.wire._onHandshakeBuffer(handshake),
      (prefix) => {
        this.wire._parse(DH_KEY_BYTES - prefix.length, (suffix) => {
          this.handleStepB1(joinKey(prefix, suffix));
          if (this.wire.destroyed) return;
          const step2 = this.generateStepB2();
          if (this.wire.destroyed || step2.length === 0) return;
          this.state = "sentPe2";
          this._handlePe3();
          this.wire._debug("PE: handled step 1, sent step 2 (responder)");
          this.wire._push(step2);
        });
      },
    );
  };

  prototype.handleOutgoing = function (this: MseEncryptor): void {
    this._detectHandshakeOrPe(
      (handshake) => {
        this.wire._debug("PE: peer sent plaintext handshake, falling back to no PE");
        this.state = "done";
        this.encryptionMethod = null;
        this.cryptoHandshakeDone = true;
        this.wire.emit("crypto-handshake");
        this.wire._onHandshakeBuffer(handshake);
      },
      (prefix) => {
        this.wire._parse(DH_KEY_BYTES - prefix.length, (suffix) => {
          this.handleStepA2(joinKey(prefix, suffix));
          if (this.wire.destroyed) return;
          this.state = "gotPe2";
          this.wire._debug("PE: handled step 2 (initiator)");
          this._advanceEncryption();
        });
      },
    );
  };

  prototype[PATCHED] = true;
}

/** Install once before WebTorrent creates its first peer wire. */
export function installMseSafetyPatch(): Promise<void> {
  if (!patchPromise) {
    patchPromise = patchMse().catch((error: unknown) => {
      patchPromise = null;
      throw error;
    });
  }
  return patchPromise;
}
