import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api, type UpdateStatus } from "../../../shared/api";
import { useApp } from "../../../app/store";
import UpdateToast from "./UpdateToast";

const status = (latestVersion: string): UpdateStatus => ({
  currentVersion: "0.8.0",
  latestVersion,
  available: true,
  supported: true,
  busy: false,
});

beforeAll(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
});

beforeEach(() => {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: "visible",
  });
  Object.defineProperty(navigator, "platform", {
    configurable: true,
    value: "Linux x86_64",
  });
  Object.defineProperty(navigator, "userAgent", {
    configurable: true,
    value: "Mozilla/5.0 (X11; Linux x86_64)",
  });
  useApp.setState({ notifications: [] });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});

describe("update notices", () => {
  it("registers the release in the notification inbox instead of a toast", async () => {
    vi.spyOn(api, "updateStatus").mockResolvedValue(status("0.9.0"));

    render(<UpdateToast />);

    await waitFor(() =>
      expect(
        useApp.getState().notifications.some(
          (item) => item.notificationId === "update:0.9.0" && item.title === "Jeff v0.9.0 disponível",
        ),
      ).toBe(true),
    );
  });

  it("does not add the same release twice", async () => {
    vi.spyOn(api, "updateStatus").mockResolvedValue(status("0.9.0"));

    render(<UpdateToast />);
    await waitFor(() => expect(useApp.getState().notifications).toHaveLength(1));
    useApp.getState().addNotification({
      kind: "aviso",
      title: "Jeff v0.9.0 disponível",
      body: "Clique para atualizar o Jeff.",
      notificationId: "update:0.9.0",
    });
    expect(useApp.getState().notifications).toHaveLength(1);
  });

  it("runs the update when the notification is clicked", async () => {
    const invoke = vi.fn().mockResolvedValue("/tmp/Jeff.AppImage");
    (window as unknown as { __TAURI_INTERNALS__?: { invoke: typeof invoke } }).__TAURI_INTERNALS__ = {
      invoke,
    };
    vi.spyOn(api, "updateStatus").mockResolvedValue({
      ...status("0.9.2"),
      supported: false,
      installers: [
        {
          kind: "linux-appimage",
          name: "Jeff.AppImage",
          url: "https://example.test/Jeff.AppImage",
        },
      ],
    });
    const startUpdate = vi.spyOn(api, "startUpdate");

    render(<UpdateToast />);
    await waitFor(() => expect(useApp.getState().notifications).toHaveLength(1));
    window.dispatchEvent(new Event("jeff:run-update"));

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        "download_update",
        expect.objectContaining({ filename: "Jeff.AppImage" }),
      ),
    );
    expect(startUpdate).not.toHaveBeenCalled();
  });
});
