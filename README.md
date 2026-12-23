# Facebook Data Image EXIF

[![Release](https://img.shields.io/github/release/addshore/facebook-data-image-exif.svg?style=flat-square)](https://github.com/addshore/facebook-data-image-exif/releases/latest)
![Build and test](https://github.com/addshore/facebook-data-image-exif/actions/workflows/build.yml/badge.svg)
[![MIT licence](https://img.shields.io/badge/license-MIT-brightgreen.svg?style=flat-square)](LICENSE)

Restore the dates, camera information and other available EXIF metadata to photos downloaded in a Facebook data export. The browser and desktop apps share the same code and interface. Everything is processed locally, without an upload, account, analytics or server-side processing.

## Using the tool

1. Download your Facebook information from Accounts Center in **JSON** format, including your photos. Select the original export ZIP or an extracted folder.
2. Review the matched images, dates and metadata. Choose the correct timezone for timestamps, and inspect individual changes. A dry run tests the metadata restoration without saving anything.
3. Restore metadata to a new ZIP or a separate output folder. Alternatively, explicitly choose to modify the source folder with `_original` backups or overwrite without backups.
4. Download the processing report for details of skipped or failed files.

The desktop app is self-contained: no separate Java installation or ExifTool is required. Downloads will be available on the [releases page](https://github.com/addshore/facebook-data-image-exif/releases). Version 0.13 is the [last Java release](https://github.com/addshore/facebook-data-image-exif/releases/tag/0.13).

The browser version works on a static host. ZIP input and output work in modern browsers; writable directory access requires a browser supporting the File System Access API (such as Chromium). In other browsers, directory selection is read-only. The desktop app is recommended for very large exports.

## Supported data

- Original `posts` album exports, newer `your_facebook_activity` and `your_activity_across_facebook` layouts, and photo metadata in `your_posts` and Messenger exports.
- JPEG, PNG and WebP images. Image pixels are not recompressed; existing unrelated metadata is preserved where supported. Other formats (including video, GIF, TIFF and HEIC) are explicitly skipped. Messenger video metadata is not yet implemented.
- Timestamp fallback for older uploads, numeric and string timestamp values, camera make/model, exposure, ISO, focal length, aperture and GPS when supplied by the export. Local timezone is the default; UTC or another IANA timezone can be selected.
- Unmatched files, malformed metadata, conflicting paths and unsupported formats are reported instead of silently modifying files.

Safety limits: 512 MiB per file, 250,000 files per export, up to 1 GiB of restored images in a ZIP output, and approximately 64 KiB per EXIF payload. Use separate-folder output for large exports. Existing backups and output copies are not silently replaced. Keep your own backup before modifying originals.

## Development

Use Node.js 24.

```sh
npm ci
npm run dev
npm run build
npm test
npx playwright install --with-deps chromium
npm run test:e2e
npm run desktop
npm run package:desktop
```

The unit tests include ported Java regression tests, fixture-based metadata round trips, and desktop filesystem safety checks. ExifTool can optionally be installed for independent metadata verification in tests; set `EXIFTOOL_PATH` to its executable if it is not on PATH. The end-to-end suite tests the built static app.

GitHub Actions builds the static web app and native desktop packages for Windows x64, Linux x64, Intel Mac and Apple Silicon Mac. The desktop builds launch as part of CI. Packages do not include a Java runtime. Mac builds are not notarized; Windows packages are not Authenticode signed.

## Static deployment

The build output is `dist/`. Cloudflare Pages configuration and security headers are included. There are no Workers, server functions, secrets or database dependencies.

```sh
npm run build
# With an authorized Cloudflare account and the intended Pages project:
npm run deploy
```

Publishing is deliberate, not automatic in CI. The static output can also be served by any compatible HTTPS static host.

## Releasing

Update the version in package.json, package-lock.json and the changelog. Test the native packages from a successful build on the intended platforms, then attach them to a tagged GitHub release. Deploy the matching static output separately if desired.
