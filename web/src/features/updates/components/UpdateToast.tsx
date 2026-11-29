import { useEffect, useRef, useState } from "react";
import { api, ApiError, type UpdateInstaller, type UpdateStatus } from "../../../shared/api";
import { isMobileViewport } from "../../../shared/ui/useIsMobile";
import { useApp } from "../../../app/store";
import { isDesktopClient } from "../../settings/store";

type Phase = "idle" | "updating" | "error";

interface TauriInternals {
  invoke?: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
}

async function clearClientCaches() {
  const tasks: Promise<unknown>[] = [];
  if ("caches" in window) {
    tasks.push((async () => {
      const keys = await caches.keys();
      await Promise.all(keys.map((key) => caches.delete(key)));
    })().catch(() => undefined));
  }
  if ("serviceWorker" in navigator) {
    tasks.push((async () => {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(registrations.map((registration) => registration.update().catch(() => undefined)));
    })().catch(() => undefined));
  }
  // A stalled service-worker update must never keep the toast spinning after
  // the server already restarted: reload even if the caches did not answer.
  await Promise.race([Promise.all(tasks), wait(2_000)]);
}

function wait(milliseconds: number) {
  return new Promise<void>((resolve) => window.setTimeout(resolve, milliseconds));
}

/** A poll of a server that is restarting must not hang the update loop forever. */
async function poll<T>(request: () => Promise<T>, timeout = 5_000): Promise<T | null> {
  try {
    return await Promise.race([request(), wait(timeout).then(() => null)]);
  } catch {
    return null;
  }
}

async function downloadApk(url: string, version: string) {
  // Android WebView ignores anchor downloads. The native opener hands the APK
  // to the system browser/download manager; an older client without the plugin
  // gets the anchor as a last resort.
  const internals = (window as unknown as {
    __TAURI_INTERNALS__?: { invoke?: (command: string, args?: Record<string, unknown>) => Promise<unknown> };
  }).__TAURI_INTERNALS__;
  if (internals?.invoke) {
    try {
      // The opener may not settle while Android sends the app to the browser:
      // the race lets the toast finish its processing instead of hanging.
      await Promise.race([
        internals.invoke("plugin:opener|open_url", { url }),
        new Promise((resolve) => window.setTimeout(resolve, 2500)),
      ]);
      return;
    } catch {
      // The capability is missing or the opener refused: try the browser below.
    }
  }
  const link = document.createElement("a");
  link.href = url;
  link.download = `jeff-v${version}.apk`;
  link.rel = "noopener";
  link.target = "_blank";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function versions(left: string, right: string): number {
  const a = left.replace(/^v/i, "").split(".").map(Number);
  const b = right.replace(/^v/i, "").split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    const x = Number.isFinite(a[index]) ? a[index] : 0;
    const y = Number.isFinite(b[index]) ? b[index] : 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

function apkVersion(url: string): string {
  return /jeff-v?(\d+\.\d+\.\d+)\.apk/i.exec(url)?.[1] ?? "";
}

async function installedAppVersion(): Promise<string> {
  const internals = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
  if (!internals?.invoke) return "";
  try {
    return String(await internals.invoke("plugin:app|version"));
  } catch {
    return "";
  }
}

function isMobile(): boolean {
  return isMobileViewport();
}

function platform(): "windows" | "linux" | "mac" | "other" {
  const value = `${navigator.userAgent} ${navigator.platform}`;
  if (/windows|win32|win64/i.test(value)) return "windows";
  if (/linux|x11/i.test(value)) return "linux";
  if (/macintosh|mac os|darwin/i.test(value)) return "mac";
  return "other";
}

function findInstaller(
  installers: UpdateInstaller[] | undefined,
  kind: UpdateInstaller["kind"],
): UpdateInstaller | undefined {
  return installers?.find((installer) => installer.kind === kind);
}

function preferredInstaller(status: UpdateStatus): UpdateInstaller | undefined {
  const installers = status.installers;
  switch (platform()) {
    case "windows":
      return (
        findInstaller(installers, "windows-nsis") ??
        findInstaller(installers, "windows-msi")
      );
    case "linux":
      return (
        findInstaller(installers, "linux-appimage") ??
        findInstaller(installers, "linux-deb") ??
        findInstaller(installers, "linux-rpm")
      );
    default:
      return undefined;
  }
}

function browserDownload(installer: UpdateInstaller) {
  const link = document.createElement("a");
  link.href = installer.url;
  link.download = installer.name;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

async function downloadInstaller(installer: UpdateInstaller): Promise<string> {
  const internals = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
  if (internals?.invoke) {
    const path = await internals.invoke("download_update", {
      url: installer.url,
      filename: installer.name,
      sha256: installer.sha256 ?? "",
    });
    if (typeof path === "string" && path.trim()) return path;
    throw new Error("O download nativo não retornou o caminho do instalador.");
  }
  browserDownload(installer);
  return "";
}

export default function UpdateToast() {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState("");
  const native = Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
  const mobileClient = native && isMobile();
  const desktopClient = !mobileClient && (isDesktopClient() || native);
  const installer = status && desktopClient ? preferredInstaller(status) : undefined;
  // A server installed with install.sh updates itself; an installed client
  // updates through its own installer or APK even when the server cannot.
  const clientCanUpdate = mobileClient ? Boolean(status?.apkUrl) : Boolean(installer);

  useEffect(() => {
    let cancelled = false;

    async function check() {
      // A hidden tab has nothing to show; the visibility handler checks again.
      if (document.visibilityState !== "visible") return;
      try {
        const next = await api.updateStatus();
        if (!cancelled) setStatus(next);
      } catch {
        // Older servers do not expose the update endpoint yet.
      }
    }

    void check();
    const timer = window.setInterval(check, 60_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void check();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);


  async function update() {
    if (!status || phase === "updating") return;
    let target = status.latestVersion;
    // Only the installed clients download a file: the browser updates the
    // server it is served from, never the desktop installer.
    setPhase("updating");
    setError("");
    try {
      if (mobileClient) {
        // The server always updates, even when this release carries no APK:
        // the APK is only the native shell's next version.
        let serverError = "";
        try {
          await api.startUpdate();
        } catch (err) {
          if (!(err instanceof ApiError && err.status === 409)) {
            serverError = err instanceof Error ? err.message : "O servidor não pôde ser atualizado.";
          }
        }
        const apkUrl = status.apkUrl ?? "";
        const installed = await installedAppVersion();
        const available = apkVersion(apkUrl);
        const download = Boolean(apkUrl) && (!installed || !available || versions(available, installed) > 0);
        if (download) {
          await downloadApk(apkUrl, available || target);
          useApp.getState().notify(
            "info",
            serverError
              ? `Download do APK aberto. O servidor não pôde ser atualizado: ${serverError}`
              : "Download do APK aberto e servidor atualizando. Autorize a instalação de apps desconhecidos, se pedido.",
          );
        } else if (apkUrl) {
          useApp.getState().notify(
            serverError ? "error" : "info",
            serverError
              ? `O servidor não pôde ser atualizado: ${serverError}`
              : "Servidor atualizando. O app já está na versão mais recente disponível.",
          );
        } else {
          useApp.getState().notify(
            serverError ? "error" : "info",
            serverError
              ? `O servidor não pôde ser atualizado: ${serverError}`
              : "Servidor atualizando. Esta release não trouxe APK; o app continua na versão instalada.",
          );
        }
        setPhase("idle");
        setStatus(null);
        return;
      }
      if (installer) {
        await downloadInstaller(installer);
        if (!status.supported) {
          useApp.getState().notify(
            "info",
            "Instalador baixado. Feche o Jeff e instale a nova versão.",
          );
          setPhase("idle");
          setStatus(null);
          return;
        }
      }
    } catch (err) {
      setPhase("error");
      setError(
        err instanceof Error
          ? err.message
          : typeof err === "string"
            ? err
            : "Não foi possível baixar o instalador.",
      );
      return;
    }

    const startedAt = Date.now();
    try {
      const start = await api.startUpdate();
      if (start.status === "current") {
        setStatus((current) => current ? {
          ...current,
          available: false,
          currentVersion: start.version,
          latestVersion: start.version,
        } : current);
        setPhase("idle");
        return;
      }
      // The status poll can be older than the release the server actually
      // started. Follow the version returned by the server, not the stale
      // toast target, or this waits forever for a version that was skipped.
      target = start.version.replace(/^v/i, "");
    } catch (err) {
      // 409 means another update request is already in flight. Keep polling
      // it instead of showing a dead-end error.
      if (!(err instanceof ApiError && err.status === 409)) {
        setPhase("error");
        setError(err instanceof Error ? err.message : "Não foi possível iniciar a atualização.");
        return;
      }
    }

    const deadline = startedAt + 180_000;
    while (Date.now() < deadline) {
      await wait(2_000);
      const update = await poll(() => api.updateStatus());
      if (!update) continue;
      const elapsed = Date.now() - startedAt;
      if (!update.busy && update.error && elapsed > 5_000 && versions(update.currentVersion, target) < 0) {
        setPhase("error");
        setError(update.error);
        return;
      }
      if (!update.busy && elapsed > 20_000 && versions(update.currentVersion, target) < 0) {
        // The updater may be waiting for its path unit. Say so instead of
        // spinning silently until the deadline.
      }
      if (!update.busy && elapsed > 45_000 && versions(update.currentVersion, target) < 0) {
        setPhase("error");
        setError("O serviço de atualização não iniciou. Confira `systemctl status jeff-update.path` no servidor e tente de novo.");
        return;
      }
      const health = await poll(() => api.health());
      if (health && (versions(health.version, target) >= 0 || versions(update.currentVersion, target) >= 0)) {
        await clearClientCaches();
        window.location.replace(window.location.href);
        return;
      }
    }
    setPhase("error");
    setError("A atualização não terminou a tempo. Recarregue a página para ver a versão atual; se continuar na antiga, reinicie o serviço.");
  }

  const visible = Boolean(status?.available) && (Boolean(status?.supported) || clientCanUpdate);

  useEffect(() => {
    if (!visible || !status) return;
    useApp.getState().addNotification({
      kind: "aviso",
      title: `Jeff v${status.latestVersion} disponível`,
      body: "Clique para atualizar o Jeff.",
      notificationId: `update:${status.latestVersion}`,
    });
  }, [status, visible]);

  useEffect(() => {
    if (phase !== "error" || !status) return;
    useApp.getState().addNotification({
      kind: "aviso",
      title: "Falha na atualização",
      body: error || "Não foi possível atualizar o Jeff.",
      notificationId: `update:error:${status.latestVersion}`,
    });
  }, [error, phase, status]);

  const updateRef = useRef<() => void>(() => undefined);
  updateRef.current = () => void update();

  useEffect(() => {
    // The update card lives in the notification inbox; clicking it asks this
    // always-mounted checker to run the same update flow the toast used to run.
    const run = () => updateRef.current();
    window.addEventListener("jeff:run-update", run);
    return () => window.removeEventListener("jeff:run-update", run);
  }, []);

  // All feedback is delivered through the notification inbox now.
  return null;
}
