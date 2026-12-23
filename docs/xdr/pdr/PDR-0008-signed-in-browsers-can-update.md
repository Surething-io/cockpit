# PDR-0008 Anyone signed in can update Cockpit from the browser, on any install

Status: accepted · 2026-12-23

## Problem
The first web update (2026-08-14) accepted only requests from the machine itself. A server is always
opened remotely, so it was refused there. A second mechanism (2026-12-01) allowed it, but only for
servers set up with a separate updater service, a `releases/` directory and three hand-copied files.
That updater never updates itself, so a fix to it did not reach a server that needed it.

## Decision
- A request that passed the token gate may update, local or remote, over HTTPS or direct IP. Without a
  token configured nobody is signed in, and only the machine itself may.
- Every npm install uses one updater, `bin/updater.mjs`, copied fresh from the running version. It
  installs over the running copy (`--prefix`), not where npm would by default. The separate updater
  is removed, without a compatibility path.
- Under a user-level systemd service the updater runs in its own scope (`systemd-run --user --scope`),
  or systemd would kill it together with the server. It stops and starts the service through
  `systemctl --user`, so the service's restart policy keeps applying.
- What would leave the server down is refused before it stops: a system-level service, or an install
  directory the account cannot write.
- The docs set servers up with a user-level service and an install the account owns.

## Rejected
- ✗ Making the separate updater update itself: it keeps two mechanisms and the manual setup.
- ✗ Keeping remote updates off: someone signed in already has a terminal, so it protects nothing.
- ✗ Asking for sudo or polkit rights to restart a system service: more setup, for more privilege.

## Cost
- Cockpit is down while npm installs, over three minutes on a server far from the registry. The
  separate updater was down only for the restart, and rolled back without downloading.
- Existing servers with a system-level service must move to the new setup to get web updates.
- The updater reports no download percentage, since npm does the download.

## Verified by
- `src/lib/authAccessGate.test.ts::lets every signed-in remote request update, over HTTP too, and no other`
- `packages/feature/workspace/src/server/api/update.test.ts::hands over for a local or a signed-in caller and refuses everyone else`
- `bin/update-control.test.mjs::finds the service that would take the updater down with the server`
- `bin/update-control.test.mjs::installs over the running copy, wherever npm would put it by default`
- `packages/feature/workspace/src/client/updateProgressStore.test.ts::keeps following an update started from another machine while the server is away`

## Revisit when
- Downtime during the install matters more than one simple mechanism.

## Related
- [updater.mjs](../../../bin/updater.mjs) · [processHandoff.ts](../../../packages/feature/workspace/src/server/processHandoff.ts)
