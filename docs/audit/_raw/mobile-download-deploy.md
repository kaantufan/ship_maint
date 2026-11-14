# Publishing the Android pilot APK (mobile download)

Scope: `neryth.com/downloads/android/neryth-cmms-1.0.0-1.apk`, linked from `/tr/mobil/` and `/en/mobile/`.
The APK is never committed, never part of `landing_page/`, never in the Docker image. It lives only in
`/home/nerythdeploy/neryth/downloads/android/` on the host and reaches Caddy through a read-only bind mount
(`./downloads:/srv/downloads:ro` on the `frontend` service).

**Update 2026-11-14: build 2 supersedes build 1.** `MOBILE_APP` now points at `neryth-cmms-1.0.0-2.apk`
(versionCode 2, 122,268,647 bytes, SHA-256 `0c71a7d2665707304ec1177c32afd9f79011b4ff0681109711ac5118a5caa7f4`, same signing
certificate, built with the Firebase config so Android push works). Everywhere below, substitute the build 2 file name,
size and SHA-256 for the build 1 values; the procedure is unchanged. Upload build 2 BEFORE deploying the landing that links to it,
and keep build 1 on the host until build 2 is confirmed. Details: `30-deliverables/mobile/android/BUILD-INFO.md`.

Build 1 (original table, kept for the first-publication steps):

| Field | Value |
| --- | --- |
| File | `neryth-cmms-1.0.0-1.apk` (version 1.0.0, build 1) |
| Size | 124,264,271 bytes (124.3 MB) |
| SHA-256 | `92d5c78a7873b41bd5faa7c9161ab9daaa807630cb45a858220aa13e039ca0ae` |
| Signing certificate SHA-256 | `CC:99:F8:0D:80:EC:EA:94:0D:A1:06:72:C8:77:5A:78:27:56:5A:30:DF:E0:98:A3:DE:59:E5:EA:73:E8:FE:16` |
| Platform | Android 10+ (minSdk 29), arm64-v8a and armeabi-v7a |

iOS has no file to publish: it goes out through TestFlight by invitation (people ask by e-mail from the page).

## 1. First publication

1. Deploy this branch the normal way (`scripts/deploy.sh`). That rebuilds the frontend image (new Caddyfile, new landing
   pages) and recreates `frontend` with the new mount. The checkout then contains `downloads/.gitkeep`.
   The deploy's clean-tree check is unaffected: everything in `downloads/` except `.gitkeep` is git-ignored.
2. On your Mac, confirm the file before sending it:
   ```bash
   shasum -a 256 /Users/kaantufan/Desktop/Projects/Neryth/30-deliverables/mobile/android/neryth-cmms-1.0.0-1.apk
   # expect 92d5c78a7873b41bd5faa7c9161ab9daaa807630cb45a858220aa13e039ca0ae
   ```
3. Upload under a name Caddy does not serve (`.part`), then rename once it is verified. SSH port 22 is
   UFW-allowlisted and your IP is dynamic, so allow the current IP first if the connection times out
   (your usual `ufw allow from <your-ip> to any port 22` command on the host).
   ```bash
   ssh nerythdeploy@<server> 'mkdir -p /home/nerythdeploy/neryth/downloads/android'
   scp /Users/kaantufan/Desktop/Projects/Neryth/30-deliverables/mobile/android/neryth-cmms-1.0.0-1.apk \
       nerythdeploy@<server>:/home/nerythdeploy/neryth/downloads/android/neryth-cmms-1.0.0-1.apk.part
   ```
4. On the host, verify, set permissions, then publish by renaming:
   ```bash
   cd /home/nerythdeploy/neryth/downloads/android
   echo "92d5c78a7873b41bd5faa7c9161ab9daaa807630cb45a858220aa13e039ca0ae  neryth-cmms-1.0.0-1.apk.part" | sha256sum -c -
   stat -c '%s' neryth-cmms-1.0.0-1.apk.part        # expect 124264271
   chmod 644 neryth-cmms-1.0.0-1.apk.part
   chmod 755 /home/nerythdeploy/neryth/downloads /home/nerythdeploy/neryth/downloads/android
   mv neryth-cmms-1.0.0-1.apk.part neryth-cmms-1.0.0-1.apk
   ```
   The bind mount is a directory mount, so the file is visible immediately; no container restart is needed.
5. Check inside the container that the file is there and the mount is read-only:
   ```bash
   cd /home/nerythdeploy/neryth
   docker compose -f docker-compose.prod.yml exec frontend ls -l /srv/downloads/android
   docker compose -f docker-compose.prod.yml exec frontend sh -c 'touch /srv/downloads/android/x' # must fail: Read-only file system
   ```

## 2. Checks through Cloudflare

```bash
U=https://neryth.com/downloads/android/neryth-cmms-1.0.0-1.apk
curl -sI "$U"
```
Expect `HTTP/2 200` and:

- `content-type: application/vnd.android.package-archive`
- `content-disposition: attachment`
- `content-length: 124264271`
- `cache-control: public, max-age=86400`
- `x-content-type-options: nosniff`
- `strict-transport-security: max-age=63072000; includeSubDomains; preload`
- `x-frame-options: DENY`, `referrer-policy: strict-origin-when-cross-origin`, the usual landing CSP and permissions policy
- `accept-ranges: bytes` (interrupted downloads can resume)
- `cf-cache-status`: `MISS` or `DYNAMIC` on the first request, `HIT` on a repeat (`.apk` is on Cloudflare's default cached
  extensions and the file is under the 512 MB Free-plan cache limit; `DYNAMIC` on every request is also acceptable)

Then the negative cases, all `404` with `cache-control: no-store`:
```bash
for p in /downloads/ /downloads /downloads/android/ /downloads/android/notes.txt /downloads/android/missing.apk; do
  printf '%s -> ' "$p"; curl -s -o /dev/null -w '%{http_code}\n' "https://neryth.com$p"
done
curl -s -o /dev/null -w 'POST %{http_code}\n' -X POST "$U"      # 404
curl -sI -r 0-99 "$U" | head -3                                  # HTTP/2 206, content-range: bytes 0-99/124264271
```
Finally the end-to-end checksum, from any machine:
```bash
curl -s "$U" | shasum -a 256     # 92d5c78a7873b41bd5faa7c9161ab9daaa807630cb45a858220aa13e039ca0ae
```
And open `https://neryth.com/en/mobile/` and `https://neryth.com/tr/mobil/` on an Android phone: the button downloads
the file and the checksum shown on the page matches.

How the route was validated before this note: the real `Caddyfile` passed `caddy validate` in the project's own
Caddy build (2.11.4 with `caddy-dns/cloudflare` v0.2.4, dummy env values), and the route block ran in that Caddy against a
test directory: 200 with the headers above for GET and HEAD, 206 for Range, 404 for every other path, method and
missing file. What was not run: a request through the real Cloudflare edge, TLS and the origin allowlist (the checks
above are that test).

## 3. Publishing a new version later

The file name carries the version, so every build gets a new URL and no cache needs purging.

1. Copy the new file next to the old one (steps 2 to 4 above with the new name, e.g. `neryth-cmms-1.1.0-2.apk`).
2. Edit only `MOBILE_APP.android` in `scripts/landing/config.mjs`: `fileName`, `version`, `build`, `sizeBytes`,
   `sha256` (and `minAndroid` if it changed). The file name must be `neryth-cmms-<version>-<build>.apk`.
3. Run `npm run quality:landing`. The build fails if a page link, checksum or size disagrees with that object.
4. Commit and deploy as usual. Landing HTML is `no-store`, so the new link is live as soon as the frontend is recreated.
5. After the pilot users have moved over, delete the old file on the host
   (`rm /home/nerythdeploy/neryth/downloads/android/neryth-cmms-1.0.0-1.apk`). Cloudflare may keep serving a cached copy
   for up to a day; purge that URL in the dashboard if it must stop at once.

## 4. Roll back

- Stop offering the file: `mv` or delete it on the host. The route then answers 404 (`no-store`), the page button stays.
- Remove the pages and route: revert the commit and redeploy. `downloads/` stays on the host and is not served.
