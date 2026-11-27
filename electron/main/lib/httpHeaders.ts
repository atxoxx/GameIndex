/**
 * HTTP header names and values cross a ByteString boundary in undici/Chromium.
 * A literal en dash (U+2013), emoji or CJK character in a Referer, plugin header
 * or content-disposition value otherwise throws synchronously inside
 * `_Headers.set` and can escape as an uncaught main-process exception.
 *
 * Percent-encoding non-ByteString code points keeps URL headers meaningful and
 * makes arbitrary plugin values safe without logging or echoing secrets.
 */
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

function byteStringValue(value: string): string {
  let result = "";
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    // Controls are never legal in a header value. Encode them instead of
    // letting undici reject the whole request (or permitting CRLF injection).
    if (codePoint > 0xff || codePoint < 0x20 || codePoint === 0x7f) {
      try {
        result += encodeURIComponent(character);
      } catch {
        // A lone surrogate is not a valid Unicode scalar; replace it rather
        // than letting the sanitizer itself throw.
        result += "%EF%BF%BD";
      }
    } else {
      result += character;
    }
  }
  return result;
}

export function sanitizeHttpHeaders(
  headers: Record<string, string> = {},
): Record<string, string> {
  const sanitized: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (!HEADER_NAME.test(name) || typeof value !== "string") continue;
    sanitized[name] = byteStringValue(value);
  }
  return sanitized;
}
