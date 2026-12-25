/** /api/opened-ports: used by chat links (agent) and Settings (workspace). */
import type { LocalService, OpenedPortsView, OpenPortResult } from "@cockpit/shared-utils/localService"
import { httpJson, postJson } from "./httpJson"

export const loadOpenedPorts = () =>
  httpJson<OpenedPortsView>("/api/opened-ports", { cache: "no-store" })

/** `confirmed`: the user said yes to opening it. Without that it only finds a port already open. */
export const openPort = ({ host, port }: LocalService, confirmed: boolean) =>
  postJson<OpenPortResult>("/api/opened-ports", { host, port, confirmed })

export const closePort = ({ host, port }: LocalService) =>
  httpJson<OpenedPortsView>("/api/opened-ports", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ host, port }),
  })
