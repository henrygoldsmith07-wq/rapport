"use client";

import { useEffect } from "react";

/**
 * Registers the local offline shell only in browsers that support service
 * workers. APP_BASE_PATH is passed by the server layout so embedded deployments
 * keep the worker scoped to Rapport instead of claiming the host origin.
 */
export function ServiceWorkerRegistration({ basePath }: { basePath: string }) {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;

    const prefix = basePath.replace(/\/$/, "");
    const workerUrl = `${prefix}/sw.js`;
    const scope = prefix ? `${prefix}/` : "/";

    void navigator.serviceWorker.register(workerUrl, { scope, updateViaCache: "none" }).catch(() => {
      // Offline support is an enhancement. A registration failure must not
      // block the local app or surface a misleading product error.
    });
  }, [basePath]);

  return null;
}
