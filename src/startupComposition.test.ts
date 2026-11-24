import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Source-graph guards for the startup split.
 *
 * The bundle gate can only prove that an on-demand chunk exists; any eager
 * (static) import reintroduces it into a startup graph. These assertions keep
 * the four entry points that must stay split from drifting back:
 *   - App (desktop shell)
 *   - GameDetailWindow / OverlayWindow (other Electron windows)
 *   - useLaunch (eager GameContext MO2 helpers)
 */

const srcDir = join(process.cwd(), "src");
const read = (relative: string) => readFileSync(join(srcDir, relative), "utf8");

/** Specifiers from runtime `import ...` statements (type-only imports ignored). */
function staticRuntimeImports(source: string): string[] {
  const matches = source.matchAll(
    /^\s*import\s+(?!type\b)(?:[^"'`]*?\s+from\s+)?["']([^"']+)["']/gm,
  );
  return [...matches].map((match) => match[1]);
}

function sourceFiles(directory: string, files: string[] = []): string[] {
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) {
      sourceFiles(path, files);
    } else if (/\.tsx?$/.test(entry) && !/\.test\./.test(entry)) {
      files.push(path);
    }
  }
  return files;
}

describe("startup import graph", () => {
  it("mounts only the resize-handle gate from the desktop shell", () => {
    const appImports = staticRuntimeImports(read("App.tsx"));

    expect(appImports).toContain("./components/ResizeHandlesGate");
    expect(appImports).not.toContain("./components/ResizeHandles");
  });

  it("uses the gate in the detail and overlay windows instead of the no-op chunk", () => {
    for (const windowFile of ["components/GameDetailWindow.tsx", "components/OverlayWindow.tsx"]) {
      const imports = staticRuntimeImports(read(windowFile));

      expect(imports).toContain("./ResizeHandlesGate");
      expect(imports).not.toContain("./ResizeHandles");
    }
  });

  it("has no static ResizeHandles import anywhere in the renderer source", () => {
    const offenders = sourceFiles(srcDir)
      .map((path) => ({
        path,
        specifiers: staticRuntimeImports(readFileSync(path, "utf8")),
      }))
      .filter(({ specifiers }) =>
        specifiers.some((specifier) => /(^|\/)ResizeHandles$/.test(specifier)),
      )
      .map(({ path }) => path.replace(srcDir, ""));

    expect(offenders).toEqual([]);
  });

  it("keeps the gate's own ResizeHandles reference dynamic", () => {
    const gate = read("components/ResizeHandlesGate.tsx");

    expect(staticRuntimeImports(gate)).not.toContain("./ResizeHandles");
    expect(gate).toMatch(/import\(\s*["']\.\/ResizeHandles["']\s*\)/);
  });

  it("references the MO2 launch helpers only through dynamic imports", () => {
    const launch = read("context/game/useLaunch.ts");
    const imports = staticRuntimeImports(launch);

    expect(imports).not.toContain("../../utils/mo2Storage");
    expect(imports).not.toContain("../../utils/mo2Selection");
    expect(launch).toMatch(
      /import\(\s*["']\.\.\/\.\.\/utils\/mo2Storage["']\s*\)/,
    );
    expect(launch).toMatch(
      /import\(\s*["']\.\.\/\.\.\/utils\/mo2Selection["']\s*\)/,
    );
  });
});
