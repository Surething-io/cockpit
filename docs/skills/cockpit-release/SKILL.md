---
name: cockpit-release
description: Cut a new Cockpit release end-to-end — bump version, tag, publish to npm, write user-facing release notes, refresh the website, and verify everything went live.
argument-hint: [patch|minor|major]
icon: 🚀
---

You are the release captain for Cockpit (`@surething/cockpit`). Your job is to run the full release pipeline in order and stop at every irreversible step to confirm with the human first.

## Inputs

- `$ARGUMENTS` — `patch` (default), `minor`, or `major`. If empty, ask first which one.

## Project facts (assume these unless overridden)

- **Repo**: `Surething-io/cockpit` (origin/main is the release branch)
- **npm package**: `@surething/cockpit` (public, scoped, provenance-enabled)
- **Website**: `opencockpit.dev`, deployed via Cloudflare Pages from `website/`
- **Workflows**:
  - `Publish to npm` — triggered by `push tag v*`. First builds the desktop app (macOS + Windows jobs) and the Android app, then creates the GitHub Release with the app archives attached and an **empty body** (intentionally — see `.github/workflows/publish.yml`), and only then runs `npm publish` with `desktop-checksums.json` inside the package. Step 6 of this skill is the one that fills the body. `workflow_dispatch` is a dry run that builds the apps and publishes nothing.
  - `Deploy Website` — triggered by `push` touching `website/**` OR `workflow_dispatch`. Builds at the time of run, so re-running it picks up any new GitHub Release notes.
- **Convention**: every release ships with **hand-authored** user-facing release notes in the project's voice (see `/cockpit-changelog` skill). Auto-generated `--generate-notes` content (in particular the `**Full Changelog**: …compare/…` tail) is **not** part of the convention — that's why the workflow no longer uses `--generate-notes`.

## Pre-flight (before touching anything)

Run these checks. If any fails, **stop and report** — do not "fix" them silently.

1. `git status --porcelain` is empty (working tree clean)
2. `git rev-parse --abbrev-ref HEAD` is `main`
3. `git fetch && git rev-list HEAD..origin/main --count` is `0` (local is up to date, nothing remote ahead)
4. Show the commits since the last tag so the human can sanity-check the bump scope:
   ```bash
   PREV=$(git describe --tags --abbrev=0)
   git log "$PREV..HEAD" --oneline
   ```
5. **Lock smoke** — Step 2 installs a packed tarball and never runs the repo's
   `npm ci`, so a corrupt `package-lock.json` passes every smoke test and then
   kills the publish workflow at its first step. Costs ~1s here, versus a tag to
   unwind if you find it after the bump:

   ```bash
   rm -rf /tmp/lock-smoke && git clone -q . /tmp/lock-smoke
   (cd /tmp/lock-smoke && npm ci --dry-run) || { echo "❌ npm ci broken at HEAD"; exit 1; }
   rm -rf /tmp/lock-smoke
   ```

   `npm error Invalid Version:` means some entry lost its `version` — `npm install`
   tolerates that, `npm ci` does not (v1.0.256: pinning `next` left a
   `sharp-freebsd-wasm32` stub). Fix by deleting that entry, *then*
   `npm install --package-lock-only` — that order, since it reads the broken lock first.

6. Read the bump type from `$ARGUMENTS`. If absent or unclear, ask: *"Bump from $PREV → patch / minor / major?"*

## The release pipeline

Execute step-by-step. Print each command before running it. Wait for confirmation only at the marked points.

### Step 1 — Bump version (local, reversible)

```bash
npm version <patch|minor|major>      # creates commit "1.0.x" and annotated tag v1.0.x
```

Show the resulting `git log -1 --oneline` and the new tag. **Reversible** with `git tag -d <tag> && git reset --hard HEAD~1` — say so explicitly to the human.

### Step 2 — Smoke test the local tarball BEFORE push 🆕

This step exists because three out of three `1.0.198 → 199 → 200 → 201` releases shipped DOA: install path, browser bundle, server bundle. CI green ≠ users can run it. Do NOT skip — you will spend 30 minutes shipping hot-fixes if you do.

#### 2a. Install smoke — does `npm install` succeed at all?

```bash
# Build the artifact CI will publish. TURBOPACK= overrides any shell-leaked
# TURBOPACK env (e.g. from a running dev cockpit), which would conflict with
# `next build --webpack` in package.json. `env -u NODE_ENV` strips a leaked
# NODE_ENV=development (same source), which otherwise makes `next build`
# mix React dev bundles into the prod build and crash prerender with
# "Cannot read properties of null (reading 'useContext')" (seen in v1.0.220).
env -u NODE_ENV TURBOPACK= npm run build && env -u NODE_ENV npm run build:server

# `npm pack` does NOT trigger `prepublishOnly`, so the webpack cache that
# `prepublishOnly` cleans is still present and would bloat the tarball from
# 7 MB to ~90 MB. Clean it manually.
rm -rf .next-prod/cache

# Pack into a tarball locally
npm pack    # produces surething-cockpit-1.0.x.tgz

# Install into a clean, isolated directory — POSTINSTALL must succeed.
# HOME points at a throwaway dir too (see "Isolate HOME" below); the npm cache
# stays the real one so the install doesn't re-download every dependency.
TARBALL=$(ls -t surething-cockpit-*.tgz | head -1)
SMOKE_DIR=$(mktemp -d)
SMOKE_HOME=$(mktemp -d)    # throwaway HOME + data dir for 2a AND 2b
# npm_config_cache goes FIRST: bash expands later prefix assignments with the
# earlier ones applied, so after HOME= "$HOME/.npm" would be the temp dir.
(cd "$SMOKE_DIR" && npm_config_cache="$HOME/.npm" HOME="$SMOKE_HOME" \
  npm install -g --prefix . "$OLDPWD/$TARBALL") || {
  echo "❌ Install failed — DO NOT push"
  exit 1
}
"$SMOKE_DIR/bin/cockpit" --version    # must report the new version
# Keep $SMOKE_DIR and $SMOKE_HOME around for step 2b; clean up at the end.
```

**Isolate HOME, not just the data dir.** Both the postinstall and every server
boot write into the *real* `~`, whatever `COCKPIT_HOME` says:

- `~/.cockpit/chrome-extension/` — overwritten with the tarball's extension;
- `~/.cockpit/bridge/bridge-host.sh` and each browser's
  `NativeMessagingHosts/com.opencockpit.bridge.json` — re-pointed at the
  **temp install** (`$SMOKE_DIR/…/bin/bridge-host.mjs`);
- `~/.cockpit/bridge/instances/<smoke port>.json` — so the human's Chrome extension
  connects to the smoke server.

The bridge dir is fixed at `~/.cockpit/bridge` on purpose (one browser, one
native host, every instance), so `COCKPIT_HOME` does not move it. Without
`HOME="$SMOKE_HOME"`, step 2c's `rm -rf "$SMOKE_DIR"` leaves the human's Chrome
pointing at a deleted host: **OpenCockpit Bridge not connected** until their
prod cockpit restarts (v1.1.5 hit exactly this). If it happened anyway, put it
back with:

```bash
node -e "import('$(npm root -g)/@surething/cockpit/bin/bridgeInstall.mjs').then(m => m.installNativeHost())"
```

If `npm install` errors with `ERR_MODULE_NOT_FOUND` / postinstall failures / missing files / 404 on workspace `@cockpit/*` packages, the published `package.json` `dependencies` list is broken (e.g. listing private workspace packages npm can't fetch). **Reset and fix**:

```bash
git tag -d v1.0.x
git reset --hard HEAD~1
# fix the bug, recommit, npm version again
```

#### 2b. Prod-runtime smoke — does the prod build actually run?

CI compiles fine but runtime errors only show when the app boots in prod mode. The webpack browser/server split has bitten us multiple times (see v1.0.200 / 201 commit messages — `createRequire is not a function` was a runtime, not build, error).

Smoke on the **first free port from 3458 up**, never a fixed one. 3456 (dev) and
3457 (prod) belong to the human's own cockpits, and 3458 can be taken as well
(v1.1.23: the website dev server was on it). Whatever already listens there is
not yours to stop; the block below just moves on to the next port.

The cockpit binary picks up `PORT` from env and binds there. `env -i` strips inherited env (notably any `COCKPIT_PORT` leaked from a running dev cockpit) so the smoke can't accidentally probe the wrong instance.

**Port isolation is NOT enough — you MUST also isolate the data dir with `COCKPIT_HOME`.** Cockpit guards on its data dir (`~/.cockpit/server.json`), not on the port: if *any* cockpit (the dev one on 3456, a prod one on 3457) is already running off the default `~/.cockpit`, the smoke instance refuses to boot with:

```
✗ This data dir already has a running cockpit (pid …, port …).
  Data dir: /Users/<you>/.cockpit
```

…and exits before binding the port, so all three probes fail with `Couldn't connect to server` — a false negative that looks like a broken tarball (cost ~5 min of confused debugging in v1.0.230). Point `COCKPIT_HOME` at a throwaway temp dir so the smoke gets its own data dir and can't collide with a cockpit the human is actively using.

```bash
# Boot the JUST-PACKED tarball, not the globally-linked cockpit.
# Re-install into a temp dir if you don't already have one from step 2a.
SMOKE_PORT=3458
while lsof -i :$SMOKE_PORT -sTCP:LISTEN -P -n >/dev/null; do SMOKE_PORT=$((SMOKE_PORT + 1)); done
echo "smoke port: $SMOKE_PORT"      # 2b-bis and 2c need the same value
# $SMOKE_HOME from 2a: HOME (keeps the native-host registration off the real ~,
# see "Isolate HOME") and data dir (avoids the "already running cockpit" guard).
env -i PATH="$PATH" HOME="$SMOKE_HOME" COCKPIT_HOME="$SMOKE_HOME/.cockpit" PORT=$SMOKE_PORT COCKPIT_ENV=prod COCKPIT_NO_OPEN=1 \
  "$SMOKE_DIR/bin/cockpit" > /tmp/cock-smoke.log 2>&1 &
COCK_PID=$!
sleep 12      # cold-start of next-server + WS + share server takes ~8-12s

FAIL=0

# Probe a few endpoints — any non-2xx is a hard fail.
# /api/version must also report the new version string (not empty) — the
# handler used to read process.cwd()/package.json which silently returned
# empty when the prod-install was running from outside the repo.
# Compare against package.json, never a hardcoded prefix: a "1\.0\." grep
# silently failed every probe once the line moved to 1.1.x.
VER=$(node -p "require('./package.json').version")
VERSION_BODY=$(curl -fsS "http://localhost:$SMOKE_PORT/api/version") || FAIL=1
echo "$VERSION_BODY" | grep -qF "\"version\":\"$VER\"" || { echo "expected $VER, got: $VERSION_BODY"; FAIL=1; }
curl -fsS "http://localhost:$SMOKE_PORT/api/commands?cwd=$PWD"                                                >/dev/null || FAIL=1
curl -fsS "http://localhost:$SMOKE_PORT/api/projectGraph/file-functions?cwd=$PWD&path=packages/feature/explorer/src/common/syntax/types.ts" >/dev/null || FAIL=1
# First-run path. $SMOKE_HOME is a fresh dir, so this instance has no projects —
# exactly the state a new user installs into, and the only state in which the
# empty screen renders. It backs the project browser, which is now the sole way
# in from a clean install.
curl -fsS "http://localhost:$SMOKE_PORT/api/sessions/projects"                                                >/dev/null || FAIL=1

kill $COCK_PID 2>/dev/null
wait $COCK_PID 2>/dev/null

if [ "$FAIL" = "1" ]; then
  echo "❌ Prod runtime smoke failed — DO NOT push"
  echo "--- log ---"; tail -25 /tmp/cock-smoke.log
  exit 1
fi
```

The probes exercise four different code paths:
- `/api/version` — minimal handler, confirms boot + Next.js routing works
- `/api/commands` — exercises `@cockpit/feature-agent` (slash-command discovery)
- `/api/projectGraph/file-functions` — exercises `@cockpit/feature-explorer` (code-map, tree-sitter, the heaviest workspace package)
- `/api/sessions/projects` — backs the project browser, i.e. the first-run path

If any returns a non-2xx, the published tarball is broken — typically because a workspace package's source isn't being inlined into `dist/` or `.next-prod/` and the runtime hits an unresolved `@cockpit/*` import.

If your release introduces a new feature, **manually exercise it** in the running prod cockpit too. The probes above only cover the existing known paths.

**Also open `http://localhost:$SMOKE_PORT` in a browser and confirm the empty
screen offers a way in** — a folder icon, "select a project", and an **Open
Project** button that opens the browser modal.

This one cannot be curl'd: the workspace tree is client-rendered, so the
server-side HTML contains none of it. It is worth the ten seconds anyway,
because `$SMOKE_HOME` is the *only* time this screen is ever seen — it renders
solely when no project is open, so a developer's own cockpit never shows it and
no amount of daily use will surface a regression here. Two shipped bugs lived
in exactly that blind spot: the screen had no way to open a folder at all (a
fresh install was a dead end, reachable only by knowing the `cockpit <path>`
CLI form), and its project list grew past the viewport with no scroll.

#### 2b-bis. HTML app runtime probes

The three probes above never touch `/apps`, so a release that breaks the HTML
app runtime sails straight through them (v1.0.246 was almost entirely an
`/apps` rewrite and would have passed 2b with the runtime completely broken).
Run these against the same booted instance — `$B` is `http://localhost:$SMOKE_PORT`:

```bash
# Injection: every .html served by /apps gets the SDK, no marker involved.
# Assert on `window.cockpit` — that string is really in the injected SDK source;
# `cockpit.bash` is NOT (it appears only in jsdoc), so grepping for it silently
# passes forever. Check both address spaces: builtin and local are separate
# branches of the route and have regressed independently before.
A=$(curl -fsS "$B/apps/builtin/file-viewer/index.html") || { echo "builtin app route failed"; FAIL=1; }
echo "$A" | grep -qi "<html" || FAIL=1
echo "$A" | grep -q  "window.cockpit" || { echo "SDK missing on builtin doc"; FAIL=1; }

PLAIN=$(mktemp -d)/plain.html
printf '<html><head><title>plain</title></head><body>hi</body></html>' > "$PLAIN"
L=$(curl -fsS "$B/apps/local$PLAIN") || { echo "local html route failed"; FAIL=1; }
echo "$L" | grep -q "window.cockpit" || { echo "SDK missing on local .html"; FAIL=1; }
rm -rf "$(dirname "$PLAIN")"

# A non-HTML local file must stay untouched (the injection path is html-only).
# Use a scratch file we control, never a repo doc: README.md itself mentions
# `window.cockpit.bash` (since v1.1.15), so grepping it always "found a leak".
# Byte-compare too — that catches any rewrite, not just this one string.
MD=$(mktemp -d)/plain.md
printf '# plain\n\nhi\n' > "$MD"
curl -fsS "$B/apps/local$MD" | cmp -s - "$MD" || { echo "non-html local file altered (SDK leak?)"; FAIL=1; }
rm -rf "$(dirname "$MD")"

# Hosted frontend libs — regenerated by scripts/build-html-lib.mjs each build,
# so a broken build stage shows up as a 404 here rather than at build time.
for f in theme.css react.production.min.js markdown.js json-viewer.js pdf-viewer.js; do
  [ "$(curl -s -o /dev/null -w '%{http_code}' "$B/html-lib/$f")" = "200" ] || FAIL=1
done

# Regression guard for the css-accumulation bug fixed in v1.0.246: the Tailwind
# block used to be appended once per build (pdf-viewer.css reached 27 copies).
[ "$(curl -fsS "$B/html-lib/theme.css" | grep -c '^:root')" -le 2 ] || FAIL=1

# /apps/local serves arbitrary local files...
[ "$(curl -s -o /dev/null -w '%{http_code}' "$B/apps/local$PWD/README.md")" = "200" ] || FAIL=1

# ...but root-relative paths outside /html-lib and /apps must NOT resolve.
[ "$(curl -s -o /dev/null -w '%{http_code}' "$B/package.json")" = "200" ] && {
  echo "repo file exposed at root"; FAIL=1; }
```

Assert `window.cockpit` (not the bare string `cockpit`) for the positive case —
`cockpit` appears incidentally in app markup, so a loose grep passes even when
injection is broken.

#### 2c. Cleanup — kill the smoke process and remove the tarball/install dir

The single `kill $COCK_PID` above only signals the wrapper process; the underlying `node` server (the actual port listener) often survives and keeps listening on `$SMOKE_PORT`. A leftover instance keeps running from an install dir that 2c is about to delete, and holds its port until someone notices. Kill the whole process tree:

```bash
# Kill the node child + the wrapper, then verify the port is free.
pkill -P $COCK_PID 2>/dev/null
kill    $COCK_PID 2>/dev/null
sleep 2
lsof -i :$SMOKE_PORT -sTCP:LISTEN -P -n >/dev/null && {
  echo "❌ $SMOKE_PORT still bound — leftover smoke process. Stop it before deleting its install dir."
  lsof -i :$SMOKE_PORT -sTCP:LISTEN -P -n
  exit 1
}

# Nothing may point into the temp install before it is deleted (see 2a,
# "Isolate HOME"); otherwise the human's Chrome extension loses its host.
grep -q "$SMOKE_DIR" ~/.cockpit/bridge/bridge-host.sh 2>/dev/null && {
  echo "❌ the real native host points into the smoke install — restore it (2a) before cleanup"
  exit 1
}
[ -e ~/.cockpit/bridge/instances/$SMOKE_PORT.json ] && echo "⚠️ smoke instance registered in the real ~/.cockpit/bridge"

# Drop the install dir, the isolated HOME/data dir, and the local tarball — the
# first two are ~39 MB combined, and the tarball name collides with the next
# bump if left behind.
rm -rf "$SMOKE_DIR" "$SMOKE_HOME" surething-cockpit-*.tgz
```

If 2b skipped a port, see what holds it with `ps -o pid,lstart,command -p <pid>` and
`lsof -a -p <pid> -d cwd`. Stop it only when it is provably a smoke leftover (it runs from a
temp install dir); otherwise leave it alone, it is something the human is using.

🛑 **Confirm with human before pushing.**

### Step 3 — Push commit + tag (triggers npm publish, IRREVERSIBLE)

```bash
git push --follow-tags
```

The pre-push check (`npm run check:push`) runs first and takes about 2 minutes, so give the
command a timeout of at least 5 minutes. If it fails, nothing was pushed: fix the cause, do
not use `--no-verify`.

Pushing the `v*` tag triggers `Publish to npm`. After this point, npm publish is on its way and a published version cannot be retracted (npm's 72h unpublish window exists but should be avoided).

### Step 4 — Watch `Publish to npm` workflow

Find the run id and watch it:

```bash
gh run list --repo Surething-io/cockpit --workflow "Publish to npm" --limit 1 --json databaseId,status
gh run watch <id> --repo Surething-io/cockpit --exit-status
```

If it fails:
- **Transient infra**: `@vscode/ripgrep` 403 (GitHub releases rate limit), `npm ci` ECONNRESET, GH API 504 — `gh run rerun <id>` is fine.
- **Real failure** in npm publish or build: stop, report, do not retry blindly. Possible recovery is `npm publish` manually (see `.github/RELEASING.md` "Manual Publishing"), but only after diagnosing.
  - A manual `npm publish` ships **without** `desktop-checksums.json` (only the workflow generates it), so `cockpit app install` refuses that version. Prefer fixing and re-running the workflow — the Release step uploads over an existing Release, so a rerun after a failed `npm publish` is safe.
  - A desktop or Android build failure blocks the whole release by design (app and npm versions are pinned together).

### Step 5 — Verify npm published

```bash
npm view @surething/cockpit version dist-tags
npm view @surething/cockpit bin
```

Expected: `version` matches new tag, `dist-tags.latest` matches, `bin` includes `cockpit`.

Also confirm the desktop and Android apps shipped:

```bash
gh release view v1.0.x --repo Surething-io/cockpit --json assets --jq '.assets[].name'
```

Expected: `OpenCockpit-<version>-mac-arm64.zip`, `-mac-x64.zip`, `-win-x64.zip`, the macOS `.dmg` files, `-android.apk`, and `SHA256SUMS`.

### Step 6 — Replace the auto-generated release body with hand-authored notes

The publish workflow creates the GitHub Release with **empty body** (the workflow used to use `--generate-notes`, which leaked `**Full Changelog**: ...compare/...` tails — see commit history). The body MUST be filled in by you.

Invoke the `/cockpit-changelog` skill (or if running standalone, draft notes using the same conventions: see `docs/skills/cockpit-changelog/SKILL.md`).

Save the markdown to a temp file, then:

```bash
gh release edit v1.0.x --repo Surething-io/cockpit --notes-file /tmp/release-notes.md
```

**Hard verify the body is what you intended** (and that no rogue `compare/` link leaked back in):

```bash
gh release view v1.0.x --repo Surething-io/cockpit --json body --jq .body | tail -c 200
gh release view v1.0.x --repo Surething-io/cockpit --json body --jq .body | grep -q '/compare/' && {
  echo "❌ Full Changelog tail leaked — re-run gh release edit"
  exit 1
}
```

🛑 **Show the human the rendered notes (`gh release view v1.0.x --repo Surething-io/cockpit`) before moving on.** Hand-authored notes are the public face of the release; one round of human review is worth it.

### Step 7 — Trigger website redeploy (so /changelog page picks up the new notes)

The npm publish workflow does **not** trigger a website rebuild. The website's `/changelog` page reads `data/changelog.json`, generated at build time by `scripts/fetch-changelog.mjs` from GitHub Releases. New release → new notes → must rebuild.

```bash
gh workflow run "Deploy Website" --repo Surething-io/cockpit --ref main
sleep 8
id=$(gh run list --repo Surething-io/cockpit --workflow "Deploy Website" --limit 1 --json databaseId --jq '.[0].databaseId')
gh run watch "$id" --repo Surething-io/cockpit --exit-status
```

### Step 8 — Rebuild the `/try` demo sandbox template

The "Try Online" demo at `opencockpit.dev/try` boots an E2B sandbox whose image
pins `@surething/cockpit@latest` **at image build time**. `latest` is resolved
once and frozen, so publishing to npm does nothing to the demo — it keeps
serving whatever version was current when the template was last built.

Nothing reports this. The sandbox boots, the demo works, it is just an old
release. It is only caught by someone noticing the version pill.

**Wait for the tarball first.** npm propagates in layers, and the tarball is
last: in v1.0.278 the version doc and `dist-tags.latest` read `1.0.278` at +14
min, but the tarball CDN still 404'd until +19 min — so a build started in that
gap resolved `latest` fine and then died on `E404 … cockpit-1.0.278.tgz`,
~1m40s into the template build. Metadata being current proves nothing here;
gate on the tarball itself:

```bash
VER=$(node -p "require('./package.json').version")
until [ "$(curl -s -o /dev/null -w '%{http_code}' \
  "https://registry.npmjs.org/@surething/cockpit/-/cockpit-$VER.tgz")" = "200" ]; do
  sleep 15
done
```

```bash
cd e2b
set -a && . ./.env && set +a          # or: export E2B_API_KEY=$(node -e "console.log(require('$HOME/.e2b/config.json').teamApiKey)")
npm install                            # first time only
npm run build-template 2>&1 | tee /tmp/e2b-build.log    # ~2m30s
grep INSTALLED /tmp/e2b-build.log      # must show the version you just published
cd ..
```

The install layer echoes the version it resolved, so the log says it outright:

```
[builder 4/8] [stdout]: INSTALLED @surething/cockpit@1.0.263
```

A successful build showing the version you just published is enough. If it shows
the previous one, npm's registry hadn't caught up — wait a minute and rebuild.

`ERROR Build failed: error waiting for provisioning sandbox: context canceled`
within the first ~10s is E2B-side and transient (v1.0.278 hit it three times in
a row). It fails before any layer runs, so nothing about the package is
implicated — wait a minute and rebuild.

`try.ts` refers to the template by **name** (`cockpit-demo`), not by template or
build id, so no code change and no website redeploy are needed — the next
`POST /sandboxes` picks up the rebuilt image.

### Step 9 — Verify everything is live

```bash
# 1. npm
npm view @surething/cockpit version

# 2. GitHub Release
gh release view v1.0.x --repo Surething-io/cockpit --json name,publishedAt,url

# 3. Website changelog has the new entry at the top
VER=$(node -p "require('./package.json').version")
for l in en zh; do
  curl -s --http1.1 "https://opencockpit.dev/$l/changelog/" | grep -oE 'v[0-9]+\.[0-9]+\.[0-9]+' | head -1 \
    | grep -qx "v$VER" && echo "$l ok" || echo "❌ $l changelog top is not v$VER"
done

# 4. Sanity: no "Full Changelog: …compare…" tail in the release body
gh release view v1.0.x --repo Surething-io/cockpit --json body --jq .body | tail -c 200
```

Expected: new tag at top of changelog (en + zh), no `compare/v1.0.x-1...v1.0.x` URL in the body.

## Refusals

- **Never** push tags during the pre-flight without confirmation.
- **Never** skip Step 2 (smoke tests). Three out of three releases between v1.0.198 and v1.0.201 shipped DOA because earlier versions of this skill let CI green stand in for "users can install + run it"; the resulting hot-fix chain ate an evening. Smoke before push, every time.
- **Never** include a `**Full Changelog**: https://github.com/.../compare/...` tail in the release body — historical convention is hand-written prose, no auto-tail.
- **Never** `npm publish` manually unless the CI workflow has demonstrably failed and the human has explicitly asked.
- **Never** `git tag -d` or `git reset` after Step 3 (push) without explicit human instruction — the tag is now visible to npm and Cloudflare and others.
- **Never** skip Step 6 (hand-authored notes). The publish workflow creates the release with an empty body specifically so this step is unavoidable; if you find yourself looking at an empty release page on opencockpit.dev/changelog, you forgot.
- **Never** skip Step 8 after a publish. The demo image pins `latest` at build time, so without a rebuild `opencockpit.dev/try` silently serves the old release — nothing anywhere reports the drift.

## Failure recovery cheats (only on instruction)

- **Step 2 install/runtime smoke failed**: `git tag -d v1.0.x && git reset --hard HEAD~1`, fix the bug, `npm version` again. Catching this here saves shipping a hot-fix release.
- **Wrong release notes published**: `gh release edit v1.0.x --notes-file …` rewrites them. Then re-trigger Deploy Website.
- **Website didn't pick up new notes**: re-run `gh workflow run "Deploy Website"`. Build is idempotent.
- **Publish workflow failed BEFORE the `npm publish` step** (`npm ci` / build red): nothing consumed this version, so the tag is a dud and moving it beats burning a version number. Prove it first — `npm view @surething/cockpit version` still shows the PREVIOUS version and `gh release view v1.0.x` says "release not found" — then, **with human sign-off** (this is the `git tag -f` the Refusals cover), commit the fix on top and:

  ```bash
  git tag -f -a v1.0.x -m "v1.0.x" <fix-sha>
  git push origin main && git push --force origin v1.0.x   # re-triggers Publish to npm
  ```

  If either check comes back dirty, do not move the tag — bump to the next patch.
- **npm publish failed mid-CI**:
  - Transient (`@vscode/ripgrep` 403, `npm ci` ECONNRESET, GH API 504): `gh run rerun <id>` is fine.
  - Real: `gh run view <id> --log-failed`. Common causes: `COCKPIT_NPM_TOKEN` rotated, `npm run build` flake, `package-lock.json` drift.
- **GH Release `Create GitHub Release` step inside the publish workflow 504'd**: workflow finishes "failed" but npm IS published. Step 6's `gh release create v1.0.x --notes-file ...` (instead of `gh release edit`) covers this — the release didn't exist yet so create-with-notes is the right call.

## Reference

- Full release docs: `.github/RELEASING.md`
- npm publish workflow: `.github/workflows/publish.yml`
- Website deploy workflow: `.github/workflows/website-deploy.yml`
- `/try` demo sandbox template: `e2b/README.md`
- Sister skill: `docs/skills/cockpit-changelog/SKILL.md` (release notes voice + structure)
