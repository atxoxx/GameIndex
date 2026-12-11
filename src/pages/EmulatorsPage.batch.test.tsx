import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import EmulatorsPage from "./EmulatorsPage";
import type { Game } from "../types/game";

const actions = vi.hoisted(() => ({
  addGame: vi.fn(),
  updateGame: vi.fn(),
  removeGames: vi.fn(),
  launchGame: vi.fn(),
  mergeGames: vi.fn(),
  patchGames: vi.fn(),
}));

const games = vi.hoisted(() => [
  {
    id: "rom-1",
    name: "Existing ROM",
    platform: "PlayStation",
    path: "/roms/one.bin",
    romPath: "/roms/one.bin",
    emulatorId: "emu-1",
    installed: true,
    playTime: "0h",
    addedAt: 1,
    favorite: true,
    sizeBytes: 10,
  },
  {
    id: "rom-2",
    name: "Second ROM",
    platform: "PlayStation",
    path: "/roms/two.bin",
    romPath: "/roms/two.bin",
    emulatorId: "emu-1",
    installed: true,
    playTime: "0h",
    addedAt: 2,
    sizeBytes: 20,
  },
]);

const invoke = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({
  openPath: vi.fn(),
  openUrl: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
  save: vi.fn(),
}));
vi.mock("../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key, language: "en" }),
}));
vi.mock("../context/SettingsContext", () => ({
  useSettings: () => ({ hostPlatform: "win32" }),
}));
vi.mock("../context/ToastContext", () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));
vi.mock("../context/GameContext", () => ({
  useGames: () => ({ games, runningGameIds: [] }),
  useGameActions: () => actions,
}));
vi.mock("../hooks/useContextMenu", () => ({
  useContextMenu: () => ({ state: null, open: vi.fn(), close: vi.fn() }),
}));
vi.mock("../hooks/useCopyToClipboard", () => ({
  useCopyToClipboard: () => vi.fn(),
}));
vi.mock("../state/taskStore", () => ({
  startTask: () => ({
    update: vi.fn(),
    complete: vi.fn(),
    fail: vi.fn(),
    cancel: vi.fn(),
  }),
}));
vi.mock("../utils/preloads", () => ({
  preloadEmulatorEditorModal: vi.fn(),
}));
vi.mock("../components/PageWidget", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("../components/AsyncSurface", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("../components/ui", () => ({
  Button: ({ children, leftIcon, isLoading, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { leftIcon?: React.ReactNode; isLoading?: boolean }) => (
    <button {...props}>{leftIcon}{children}</button>
  ),
  ConfirmModal: () => null,
  PageHeader: ({ title, actions: headerActions }: { title: React.ReactNode; actions?: React.ReactNode }) => (
    <div><h1>{title}</h1>{headerActions}</div>
  ),
  StatBand: () => null,
  SubTabs: () => null,
  Skeleton: () => null,
}));
vi.mock("../components/emulators/EmulatorSystemsRail", () => ({ default: () => null }));
vi.mock("../components/emulators/EmulatorSystemHeader", () => ({ default: () => null }));
vi.mock("../components/emulators/EmulatorRomInspector", () => ({ default: () => null }));
vi.mock("../components/emulators/EmulatorFirmwareTab", () => ({ default: () => null }));
vi.mock("../components/emulators/EmulatorHealthTab", () => ({ default: () => null }));
vi.mock("../components/emulators/EmulatorRomBrowser", () => ({
  default: ({
    onScan,
    onRecalcSizes,
  }: {
    onScan: () => void;
    onRecalcSizes: () => void;
  }) => (
    <div>
      <button data-testid="scan-roms" onClick={onScan}>scan</button>
      <button data-testid="recalc-roms" onClick={onRecalcSizes}>recalc</button>
    </div>
  ),
}));

const emulator = {
  id: "emu-1",
  name: "PlayStation",
  platform: "PlayStation",
  executablePath: "C:/emu.exe",
  argumentsTemplate: '"%ROM%"',
  romFolder: "C:/roms",
  createdAt: 1,
  updatedAt: 1,
};

beforeEach(() => {
  actions.mergeGames.mockClear();
  actions.patchGames.mockClear();
  actions.addGame.mockClear();
  actions.updateGame.mockClear();
  invoke.mockReset();
  invoke.mockImplementation((command: string) => {
    if (command === "list_emulators") return Promise.resolve([emulator]);
    if (command === "scan_emulator_roms") {
      return Promise.resolve([
        { ...games[0], sizeBytes: 11, name: "Scanned ROM" } as Game,
        { ...games[1], sizeBytes: 22 } as Game,
        { ...games[0], id: "rom-3", name: "New ROM", sizeBytes: 30 } as Game,
      ]);
    }
    if (command === "recalc_rom_sizes") {
      return Promise.resolve([
        { ...games[0], sizeBytes: 99 } as Game,
        { ...games[1], sizeBytes: 20 } as Game,
      ]);
    }
    return Promise.resolve(null);
  });
});

afterEach(cleanup);

describe("EmulatorsPage batched ROM updates", () => {
  function renderPage() {
    return render(
      <MemoryRouter initialEntries={["/emulators/emu-1"]}>
        <Routes>
          <Route path="/emulators/:emulatorId" element={<EmulatorsPage />} />
        </Routes>
      </MemoryRouter>,
    );
  }

  it("commits a scan as one full-row merge instead of per-ROM writes", async () => {
    renderPage();
    const scan = await screen.findByTestId("scan-roms");
    fireEvent.click(scan);

    await waitFor(() => expect(actions.mergeGames).toHaveBeenCalledTimes(1));
    const rows = actions.mergeGames.mock.calls[0][0] as Game[];
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ id: "rom-1", favorite: true, sizeBytes: 11 });
    expect(actions.addGame).not.toHaveBeenCalled();
    expect(actions.updateGame).not.toHaveBeenCalled();
  });

  it("applies recalculated sizes through one patchGames call", async () => {
    renderPage();
    const recalc = await screen.findByTestId("recalc-roms");
    fireEvent.click(recalc);

    await waitFor(() => expect(actions.patchGames).toHaveBeenCalledTimes(1));
    expect(actions.patchGames).toHaveBeenCalledWith([
      { id: "rom-1", patch: { sizeBytes: 99 } },
    ]);
    expect(actions.updateGame).not.toHaveBeenCalled();
  });
});
