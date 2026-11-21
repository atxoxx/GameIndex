/**
 * Neutral shell-like argument splitter shared by the launch and compatibility
 * features. Lives in `lib` so neither feature has to import the other's
 * internals (the old `compatibility -> launch/scripts` edge closed the
 * `launch <-> compatibility` cycle).
 */

/**
 * Split a launch-argument string the way a POSIX shell would: quotes group
 * words and a backslash escapes the next character. Falls back to plain
 * whitespace splitting when the string is malformed (an unbalanced quote can
 * never block a launch).
 */
export function splitLaunchArgs(args: string): string[] {
  const out: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let hasToken = false;
  for (let i = 0; i < args.length; i += 1) {
    const ch = args[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (ch === "\\" && quote === '"' && i + 1 < args.length) {
        current += args[i + 1];
        i += 1;
      } else {
        current += ch;
      }
      hasToken = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (ch === "\\" && i + 1 < args.length) {
      current += args[i + 1];
      i += 1;
      hasToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        out.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }
  if (quote !== null) {
    // Unbalanced quote: the shell would reject it, so use the dumb fallback.
    return args.trim() ? args.trim().split(/\s+/) : [];
  }
  if (hasToken) out.push(current);
  return out;
}
