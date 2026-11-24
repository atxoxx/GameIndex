import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import SettingsPage from "./SettingsPage";

const h = vi.hoisted(() => ({ invoke: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: h.invoke }));
vi.mock("../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}));
vi.mock("../context/SettingsContext", () => ({
  useSettings: () => ({ showFullLinuxUi: false }),
}));
vi.mock("../context/ToastContext", () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));
vi.mock("../context/GameContext", () => ({
  useGameActions: () => ({ getGames: () => [], removeGames: vi.fn() }),
}));
vi.mock("../sync/stores/StoreSyncContext", () => ({
  useStoreSync: () => ({
    steam: { steamAuth: { isAuthenticated: false } },
    epic: { epicAuth: { isAuthenticated: false } },
    gog: { gogAuth: { isAuthenticated: false } },
  }),
}));
vi.mock("../hooks/useAppVersion", () => ({ useAppVersion: () => "test" }));
vi.mock("../utils/preload", () => ({ useIdlePrefetch: vi.fn() }));
vi.mock("../utils/preloads", () => ({ preloadSettingsTab: vi.fn() }));
vi.mock("./settings/useSectionScroll", () => ({ useSectionScroll: () => undefined }));
vi.mock("./settings/SettingsSidebar", () => ({ default: () => null }));
vi.mock("./settings/SettingsOverviewTab", () => ({
  default: () => <div>overview-tab</div>,
}));
vi.mock("./settings/GeneralTab", () => ({ default: () => <div>general-tab</div> }));
vi.mock("./settings/IntegrationsTab", () => ({
  default: () => <div>integrations-tab</div>,
}));
vi.mock("../components/AsyncSurface", async () => {
  const { Suspense: LoadBoundary } = await import("react");
  return {
    default: ({ children }: { children: ReactNode }) => (
      <LoadBoundary fallback={null}>{children}</LoadBoundary>
    ),
  };
});
vi.mock("../components/ui", () => ({
  Button: ({ children }: { children?: ReactNode }) => <button>{children}</button>,
  PageHeader: () => <header />,
}));
vi.mock("../components/ui/Skeleton", () => ({ Skeleton: () => null }));

function OpenOverviewButton() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate("/settings/overview")}>
      open overview
    </button>
  );
}

function renderSettings(path: string, withNavigation = false) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/settings/:tab" element={<SettingsPage />} />
      </Routes>
      {withNavigation && <OpenOverviewButton />}
    </MemoryRouter>,
  );
}

describe("Settings integration probe activation", () => {
  beforeEach(() => {
    h.invoke.mockReset().mockImplementation((command: string) => {
      if (command.endsWith("is_authenticated")) return Promise.resolve(false);
      if (command.endsWith("detect_client")) {
        return Promise.resolve({ clientInstalled: false, clientPath: "" });
      }
      if (command === "humble_get_settings") {
        return Promise.resolve({
          connectAccount: false,
          ignoreThirdPartyStoreGames: true,
          importThirdPartyDrmFree: false,
          importGeneralLibrary: true,
          importGameExtras: false,
          importTroveGames: false,
          launchViaHumbleApp: true,
        });
      }
      if (command === "uplay_get_settings") {
        return Promise.resolve({
          importInstalledGames: true,
          importUninstalledGames: false,
        });
      }
      return Promise.resolve(null);
    });
  });

  it("does not probe integrations on an inactive tab", async () => {
    renderSettings("/settings/general");
    await screen.findByText("general-tab");
    await act(async () => {});

    expect(h.invoke).not.toHaveBeenCalled();
  });

  it.each([
    ["/settings/overview", "overview-tab"],
    ["/settings/integrations", "integrations-tab"],
  ])("probes integrations on %s", async (path, tabText) => {
    renderSettings(path);
    await screen.findByText(tabText);

    await waitFor(() =>
      expect(h.invoke).toHaveBeenCalledWith("humble_is_authenticated")
    );
    expect(h.invoke).toHaveBeenCalledWith("rockstar_detect_client");
    expect(h.invoke).toHaveBeenCalledWith("uplay_detect_client");
  });

  it("starts probing when navigating from an inactive tab to Overview", async () => {
    renderSettings("/settings/general", true);
    await screen.findByText("general-tab");
    expect(h.invoke).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "open overview" }));
    await screen.findByText("overview-tab");

    await waitFor(() =>
      expect(h.invoke).toHaveBeenCalledWith("humble_is_authenticated")
    );
  });
});
