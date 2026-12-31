# Third-Party Notices

Custotal bundles third-party software in its two container images. This file is the
complete inventory for those images: every component, its exact version, its license
and its copyright holder. It ships in both images at
`/usr/share/licenses/custotal/THIRD-PARTY-NOTICES.md`.

| Image               | Third-party content                                                                                  |
| ------------------- | ---------------------------------------------------------------------------------------------------- |
| `custotal-backend`  | 108 npm packages (§1), Node.js 24.19.0 and Debian bookworm (§3)                                      |
| `custotal-frontend` | 10 npm packages bundled into the SPA, including the IBM Plex webfonts (§2), and nginx on Alpine (§3) |

Build and test tooling is not in either image and is not itemised here; §4 records the
only build-time licenses that are not plain permissive.

## 1. `custotal-backend` — 108 npm packages

Installed under `/app/node_modules` and `/app/apps/api/node_modules`. Versions are
exact, as resolved by `pnpm-lock.yaml`. License is stated once per group; an asterisk
marks a holder taken from package metadata because the package ships no copyright line.

### Apache-2.0 (5) — [license text](https://spdx.org/licenses/Apache-2.0.html)

| Package                        | Version | Copyright holder              |
| ------------------------------ | ------- | ----------------------------- |
| `@prisma/adapter-pg`           | 7.10.1  | Prisma Data, Inc.<sup>*</sup> |
| `@prisma/client`               | 7.10.1  | Prisma Data, Inc.<sup>*</sup> |
| `@prisma/client-runtime-utils` | 7.10.1  | Prisma Data, Inc.<sup>*</sup> |
| `@prisma/debug`                | 7.10.1  | Prisma Data, Inc.<sup>*</sup> |
| `@prisma/driver-adapter-utils` | 7.10.1  | Prisma Data, Inc.<sup>*</sup> |

### BSD-3-Clause (3) — [license text](https://spdx.org/licenses/BSD-3-Clause.html)

| Package    | Version | Copyright holder                                                                                  |
| ---------- | ------- | ------------------------------------------------------------------------------------------------- |
| `bcryptjs` | 3.0.3   | 2012 Nevins Bartolomeo<br>2012 Shane Girish<br>2025 Daniel Wirtz                                  |
| `qs`       | 6.16.2  | 2014, Nathan LaFreniere and other [contributors] https://github.com/ljharb/qs/graphs/contributors |
| `qs`       | 6.17.1  | 2014, Nathan LaFreniere and other [contributors] https://github.com/ljharb/qs/graphs/contributors |

### ISC (7) — [license text](https://spdx.org/licenses/ISC.html)

| Package           | Version | Copyright holder                    |
| ----------------- | ------- | ----------------------------------- |
| `get-caller-file` | 2.0.5   | 2018 Stefan Penner                  |
| `inherits`        | 2.0.4   | Isaac Z. Schlueter                  |
| `once`            | 1.4.0   | Isaac Z. Schlueter and Contributors |
| `pg-int8`         | 1.0.1   | 2017, Charmander                    |
| `setprototypeof`  | 1.2.0   | 2015, Wes Todd                      |
| `split2`          | 4.2.0   | 2014-2018, Matteo Collina           |
| `wrappy`          | 1.0.2   | Isaac Z. Schlueter and Contributors |

### MIT-0 (1) — [license text](https://spdx.org/licenses/MIT-0.html)

| Package      | Version | Copyright holder         |
| ------------ | ------- | ------------------------ |
| `nodemailer` | 10.6.7  | 2011-2023 Andris Reinman |

### MIT (92) — [license text](https://spdx.org/licenses/MIT.html)

| Package                   | Version | Copyright holder                                                                                            |
| ------------------------- | ------- | ----------------------------------------------------------------------------------------------------------- |
| `@pinojs/redact`          | 0.4.0   | 2025 pinojs contributors                                                                                    |
| `@types/node`             | 26.6.6  | Microsoft Corporation                                                                                       |
| `@types/pg`               | 8.23.1  | Microsoft Corporation                                                                                       |
| `accepts`                 | 2.0.0   | 2014 Jonathan Ong<br>2015 Douglas Christopher Wilson                                                        |
| `atomic-sleep`            | 1.0.0   | 2020 David Mark Clements                                                                                    |
| `body-parser`             | 2.4.0   | 2014 Jonathan Ong<br>2014-2015 Douglas Christopher Wilson                                                   |
| `bytes`                   | 3.1.2   | 2012-2014 TJ Holowaychuk<br>2015 Jed Watson                                                                 |
| `call-bind-apply-helpers` | 1.0.2   | 2024 Jordan Harband                                                                                         |
| `call-bound`              | 1.0.4   | 2024 Jordan Harband                                                                                         |
| `content-disposition`     | 2.0.1   | 2014-2017 Douglas Christopher Wilson                                                                        |
| `content-type`            | 2.1.0   | 2015 Douglas Christopher Wilson                                                                             |
| `cookie`                  | 0.7.2   | 2012-2014 Roman Shtylman<br>2015 Douglas Christopher Wilson                                                 |
| `cookie-parser`           | 1.4.7   | 2014 TJ Holowaychuk<br>2015 Douglas Christopher Wilson                                                      |
| `cookie-signature`        | 1.0.6   | 2012 LearnBoost<sup>*</sup>                                                                                 |
| `cookie-signature`        | 1.2.2   | 2012–2024 LearnBoost and other contributors                                                                 |
| `debug`                   | 4.4.3   | 2014-2017 TJ Holowaychuk<br>2018-2021 Josh Junon                                                            |
| `depd`                    | 2.0.0   | 2014-2018 Douglas Christopher Wilson                                                                        |
| `dunder-proto`            | 1.0.1   | 2024 ECMAScript Shims                                                                                       |
| `ee-first`                | 1.1.1   | 2014 Jonathan Ong                                                                                           |
| `encodeurl`               | 2.0.3   | 2016 Douglas Christopher Wilson                                                                             |
| `es-define-property`      | 1.0.1   | 2024 Jordan Harband                                                                                         |
| `es-errors`               | 1.3.0   | 2024 Jordan Harband                                                                                         |
| `es-object-atoms`         | 1.1.2   | 2024 Jordan Harband                                                                                         |
| `escape-html`             | 1.0.3   | 2012-2013 TJ Holowaychuk<br>2015 Andreas Lubbe<br>2015 Tiancheng "Timothy" Gu                               |
| `etag`                    | 1.8.1   | 2014-2016 Douglas Christopher Wilson                                                                        |
| `express`                 | 5.3.0   | 2009-2014 TJ Holowaychuk<br>2013-2014 Roman Shtylman<br>2014-2015 Douglas Christopher Wilson                |
| `express-rate-limit`      | 8.7.6   | 2023 Nathan Friedly, Vedant K                                                                               |
| `finalhandler`            | 2.1.1   | 2014-2022 Douglas Christopher Wilson                                                                        |
| `forwarded`               | 0.2.0   | 2014-2017 Douglas Christopher Wilson                                                                        |
| `fresh`                   | 2.0.0   | 2012 TJ Holowaychuk<br>2016-2017 Douglas Christopher Wilson                                                 |
| `function-bind`           | 1.1.2   | 2013 Raynos                                                                                                 |
| `get-intrinsic`           | 1.3.0   | 2020 Jordan Harband                                                                                         |
| `get-proto`               | 1.0.1   | 2025 Jordan Harband                                                                                         |
| `gopd`                    | 1.2.0   | 2022 Jordan Harband                                                                                         |
| `has-symbols`             | 1.1.0   | 2016 Jordan Harband                                                                                         |
| `hasown`                  | 2.0.4   | Jordan Harband and contributors                                                                             |
| `http-errors`             | 2.0.1   | 2014 Jonathan Ong<br>2016 Douglas Christopher Wilson                                                        |
| `iconv-lite`              | 0.7.3   | 2011 Alexander Shtuchkin                                                                                    |
| `ip-address`              | 10.7.5  | 2011 by Beau Gunderson                                                                                      |
| `ipaddr.js`               | 1.9.1   | 2011-2017 whitequark                                                                                        |
| `is-promise`              | 4.0.0   | 2014 Forbes Lindesay                                                                                        |
| `math-intrinsics`         | 1.1.0   | 2024 ECMAScript Shims                                                                                       |
| `media-typer`             | 1.1.1   | 2014-2017 Douglas Christopher Wilson                                                                        |
| `merge-descriptors`       | 2.0.0   | Jonathan Ong<br>Douglas Christopher Wilson<br>Sindre Sorhus https://sindresorhus.com                        |
| `mime-db`                 | 1.54.0  | 2014 Jonathan Ong<br>2015-2022 Douglas Christopher Wilson                                                   |
| `mime-types`              | 3.0.2   | 2014 Jonathan Ong<br>2015 Douglas Christopher Wilson                                                        |
| `ms`                      | 2.1.3   | 2020 Vercel, Inc                                                                                            |
| `negotiator`              | 1.1.0   | 2012-2014 Federico Romero<br>2012-2014 Isaac Z. Schlueter<br>2014-2015 Douglas Christopher Wilson           |
| `object-inspect`          | 1.14.0  | 2013 James Halliday                                                                                         |
| `on-exit-leak-free`       | 2.1.2   | 2021 Matteo Collina                                                                                         |
| `on-finished`             | 2.4.2   | 2013 Jonathan Ong<br>2014 Douglas Christopher Wilson                                                        |
| `parseurl`                | 1.3.3   | 2014 Jonathan Ong<br>2014-2017 Douglas Christopher Wilson                                                   |
| `path-to-regexp`          | 8.4.2   | 2014 Blake Embrey                                                                                           |
| `pg`                      | 8.23.1  | 2010 - 2021 Brian Carlson                                                                                   |
| `pg-connection-string`    | 2.14.1  | 2014 Iced Development                                                                                       |
| `pg-pool`                 | 3.14.0  | 2017 Brian M. Carlson                                                                                       |
| `pg-protocol`             | 1.16.1  | 2010 - 2021 Brian Carlson                                                                                   |
| `pg-types`                | 2.2.0   | 2014 Brian M. Carlson<sup>*</sup>                                                                           |
| `pgpass`                  | 1.0.5   | 2017 Hannes Hörl<sup>*</sup>                                                                                |
| `pino`                    | 10.4.0  | 2016-present Matteo Collina, David Mark Clements and the Pino contributors listed at and in the README file |
| `pino-abstract-transport` | 3.0.0   | 2021 pino                                                                                                   |
| `pino-http`               | 11.0.0  | 2024 Matteo Collina<br>2024 David Mark Clements                                                             |
| `pino-std-serializers`    | 7.1.0   | Mateo Collina, David Mark Clements, James Sumners                                                           |
| `postgres-array`          | 2.0.0   | Ben Drucker bendrucker.me                                                                                   |
| `postgres-array`          | 3.0.4   | Ben Drucker bendrucker.me                                                                                   |
| `postgres-bytea`          | 1.0.1   | Ben Drucker bendrucker.me                                                                                   |
| `postgres-date`           | 1.0.7   | Ben Drucker bendrucker.me                                                                                   |
| `postgres-interval`       | 1.2.0   | Ben Drucker bendrucker.me                                                                                   |
| `process-warning`         | 5.1.1   | 2020-present The Fastify team                                                                               |
| `proxy-addr`              | 2.0.8   | 2014-2016 Douglas Christopher Wilson                                                                        |
| `quick-format-unescaped`  | 4.0.4   | 2016-2019 David Mark Clements                                                                               |
| `range-parser`            | 1.3.0   | 2012-2014 TJ Holowaychuk<br>2015-2016 Douglas Christopher Wilson                                            |
| `raw-body`                | 3.0.2   | 2013-2014 Jonathan Ong<br>2014-2022 Douglas Christopher Wilson                                              |
| `real-require`            | 1.0.0   | 2021 Paolo Insogna and the real-require contributors                                                        |
| `router`                  | 2.3.0   | 2013 Roman Shtylman<br>2014-2022 Douglas Christopher Wilson                                                 |
| `safe-stable-stringify`   | 2.5.0   | Ruben Bridgewater                                                                                           |
| `safer-buffer`            | 2.1.2   | 2018 Nikita Skovoroda                                                                                       |
| `send`                    | 1.2.1   | 2012 TJ Holowaychuk<br>2014-2022 Douglas Christopher Wilson                                                 |
| `serve-static`            | 2.2.1   | 2010 Sencha Inc<br>2011 LearnBoost<br>2011 TJ Holowaychuk<br>2014-2016 Douglas Christopher Wilson           |
| `side-channel`            | 1.1.1   | 2019 Jordan Harband                                                                                         |
| `side-channel-list`       | 1.0.1   | 2024 Jordan Harband                                                                                         |
| `side-channel-map`        | 1.0.1   | 2024 Jordan Harband                                                                                         |
| `side-channel-weakmap`    | 1.0.2   | 2019 Jordan Harband                                                                                         |
| `sonic-boom`              | 4.2.1   | 2017 Matteo Collina                                                                                         |
| `statuses`                | 2.0.2   | 2014 Jonathan Ong<br>2016 Douglas Christopher Wilson                                                        |
| `thread-stream`           | 4.2.1   | 2021 Matteo Collina                                                                                         |
| `toidentifier`            | 1.0.1   | 2016 Douglas Christopher Wilson                                                                             |
| `type-is`                 | 2.1.0   | 2014 Jonathan Ong<br>2014-2015 Douglas Christopher Wilson                                                   |
| `undici-types`            | 8.9.0   | Matteo Collina and Undici contributors                                                                      |
| `unpipe`                  | 1.0.0   | 2015 Douglas Christopher Wilson                                                                             |
| `vary`                    | 1.1.2   | 2014-2017 Douglas Christopher Wilson                                                                        |
| `xtend`                   | 4.0.2   | 2012-2014 Raynos                                                                                            |

`@types/node`, `@types/pg` and `undici-types` are TypeScript declarations: they hold
no shipped code and are present only because Prisma declares them. The image installs
with `--prod --no-optional` (`apps/api/Dockerfile`), so optional edges resolved in
`pnpm-lock.yaml` are absent from the tree and from this inventory: `pg-cloudflare`
(optional for `pg`) and the optional `prisma` and `typescript` peers of `@prisma/client`.

## 2. `custotal-frontend` — 10 npm packages and webfonts

The image serves `apps/web/dist`: JavaScript bundled from the packages below, CSS
compiled from Tailwind, and the IBM Plex webfonts. Fonts are redistributed
unmodified; the OFL-1.1 text that must travel with them is reproduced in Appendix D.

### OFL-1.1 (2) — [license text](https://spdx.org/licenses/OFL-1.1.html)

| Package                     | Version | Copyright holder           |
| --------------------------- | ------- | -------------------------- |
| `@fontsource/ibm-plex-mono` | 5.3.2   | 2017 IBM Corp.<sup>*</sup> |
| `@fontsource/ibm-plex-sans` | 5.3.1   | 2019 IBM Corp.<sup>*</sup> |

### MIT (8) — [license text](https://spdx.org/licenses/MIT.html)

| Package                    | Version | Copyright holder                                                                                        |
| -------------------------- | ------- | ------------------------------------------------------------------------------------------------------- |
| `@remix-run/route-pattern` | 0.22.1  | 2025 Shopify Inc                                                                                        |
| `clsx`                     | 2.1.1   | Luke Edwards lukeed.com                                                                                 |
| `cookie-es`                | 3.1.1   | 2012-2014 Roman Shtylman<br>2015 Douglas Christopher Wilson<br>2015 Nathan Friedly http://nfriedly.com/ |
| `react`                    | 19.3.1  | Meta Platforms, Inc. and affiliates                                                                     |
| `react-dom`                | 19.3.1  | Meta Platforms, Inc. and affiliates                                                                     |
| `react-router`             | 8.5.4   | React Training LLC 2015-2019<br>Remix Software Inc. 2020-2021<br>Shopify Inc. 2022-2023                 |
| `scheduler`                | 0.28.0  | Meta Platforms, Inc. and affiliates                                                                     |
| `tailwind-merge`           | 3.7.3   | 2021 Dany Castillo                                                                                      |

## 3. Container base software

| Component          | Version                   | License                                                          | Note                                                                              |
| ------------------ | ------------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Node.js            | 24.19.0                   | MIT, plus V8, OpenSSL, ICU, nghttp2 and zlib notices             | `/usr/local/LICENSE` and Node's own notices are retained in the image.            |
| Debian             | bookworm-slim             | Mixed: GPL-2.0-or-later, LGPL-2.1-or-later, BSD, MIT, Apache-2.0 | `/usr/share/doc/*/copyright` files retained. Operating system, not Custotal code. |
| nginx              | `nginx:stable-alpine`     | BSD-2-Clause                                                     | Static file server for `custotal-frontend`.                                       |
| Alpine Linux, musl | `nginx:stable-alpine`     | MIT and others                                                   | Operating system of the base image.                                               |
| PostgreSQL         | 18 (`postgres:18-alpine`) | PostgreSQL (Appendix E)                                          | Pulled by the operator via `docker/compose.yaml`; not bundled by Custotal.        |

Custotal does not modify any base-image component, so no copyleft obligation attaches
to its own code. The Debian and Alpine userland does contain GPL- and LGPL-licensed
packages; they ship unmodified with their copyright files, and their source is
available from the distribution archives at the versions pinned by the image tag.

## 4. Licenses that need more than a name

Build and test tooling (490 packages) is deliberately not itemised. It is absent from
both runtime images, so no attribution obligation reaches their recipients; and the
`-tools` image, which does copy the tree, still carries each package's own license and
notice files where the package is installed. What does need recording is the handful of
build-time licenses that are not plain permissive:

| License                                                       | Packages                                                                                                      | Why it raises no obligation                                                                                  |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| [MIT OR CC0-1.0](https://spdx.org/licenses/MIT.html)          | `type-fest@5.9.0`                                                                                             | Dual-licensed, recipient may choose. Custotal takes it under MIT.                                            |
| [0BSD](https://spdx.org/licenses/0BSD.html)                   | `tslib@2.8.1`                                                                                                 | Permissive with no attribution requirement.                                                                  |
| [BlueOak-1.0.0](https://spdx.org/licenses/BlueOak-1.0.0.html) | `@isaacs/nonrecursive-glob-match@1.1.14`<br>`graceful-fs@4.2.12`<br>`lru-cache@11.6.0`<br>`minimatch@11.0.31` | Permissive, but the license text must travel with the software. Not redistributed.                           |
| [CC-BY-4.0](https://spdx.org/licenses/CC-BY-4.0.html)         | `caniuse-lite@1.0.30001810`                                                                                   | Attribution binds redistribution of the data; Custotal ships none of it.                                     |
| [CC0-1.0](https://spdx.org/licenses/CC0-1.0.html)             | `mdn-data@2.27.1`                                                                                             | Public-domain dedication, no conditions.                                                                     |
| [EPL-2.0](https://spdx.org/licenses/EPL-2.0.html)             | `elkjs@0.11.1`                                                                                                | Weak copyleft on the EPL module only. Not shipped.                                                           |
| [MIT AND ISC](https://spdx.org/licenses/MIT.html)             | `@visx/vendor@4.0.0-alpha.0`                                                                                  | Compound: both texts apply; reproduced in Appendices A and B.                                                |
| [MPL-2.0](https://spdx.org/licenses/MPL-2.0.html)             | `lightningcss@1.33.0`<br>`lightningcss-win32-x64-msvc@1.33.0`                                                 | File-level copyleft: reaches only MPL-licensed files. Custotal modifies none and ships none of their source. |
| [PSF-2.0](https://spdx.org/licenses/PSF-2.0.html)             | `argparse@3.0.4`                                                                                              | Python Foundation license for a build-only argument parser.                                                  |

**Apache-2.0 components.** `@prisma/client`, `@prisma/adapter-pg`,
`@prisma/driver-adapter-utils`, `@prisma/debug` and `@prisma/client-runtime-utils`
(7.10.1) ship the Apache-2.0 text with an unfilled appendix — no copyright line. The
holder is recorded here as Prisma Data, Inc., and the §4(d) notice is:

```text
This product includes software developed at Prisma (https://www.prisma.io/).
Copyright Prisma Data, Inc.
```

The full Apache-2.0 text is [`LICENSE`](LICENSE), which ships beside this file.

**Other points worth stating.** `nodemailer` 10.6.1 is MIT-0 (attribution waived, but
not MIT). `bcryptjs` 3.0.3 is BSD-3-Clause, whose non-endorsement clause covers the
holders' names. `@prisma/studio-core` and the Playwright packages ship their own
`NOTICE` files upstream; they appear only in the `-tools` image and the test
environment, and those files are retained unmodified where installed. No GPL, AGPL or
LGPL software exists in any npm tree.

## 5. Updating this file

The inventory is data, not prose: regenerate it after any dependency change.

```sh
pnpm licenses list --prod --json   # §1 and §2
```

Add the resolved version and the copyright line from the package's own `LICENSE`
file. §4 changes only when a build-time package gains or loses a non-permissive
license. A version bump that lands without a matching row here is a release blocker:
Apache-2.0 §4(d) requires the notice to describe what is actually distributed.

## Appendix — license texts

Reproduced so that a recipient of a Custotal image needs no network access to satisfy
an attribution condition. Apache-2.0 is not repeated here: it is `LICENSE`. MIT-0
needs no reproduction.

### A. MIT

Covers every MIT-licensed package in §1 and §2; each holder is in its table row.

```text
MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### B. ISC

```text
ISC License

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND
FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.
```

### C. BSD 3-Clause and BSD 2-Clause

BSD-3-Clause covers `bcryptjs` (§1); BSD-2-Clause covers nginx (§3).

```text
BSD 3-Clause License

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its contributors
   may be used to endorse or promote products derived from this software
   without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

---

BSD 2-Clause License

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

### D. SIL Open Font License 1.1

Covers the IBM Plex webfonts in §2, as published by the font package. IBM Plex Mono
ships the same text under `Copyright 2017 IBM Corp. All rights reserved.`

```text
Copyright 2019 IBM Corp. All rights reserved. IBMPlexSans-Italic[wdth,wght].ttf: Copyright 2019 IBM Corp. All rights reserved.

This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is copied below, and is also available with a FAQ at:
http://scripts.sil.org/OFL


-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
```

### E. PostgreSQL License

Covers the PostgreSQL 18 server the operator pulls in §3.

```text
PostgreSQL Database Management System
(formerly known as Postgres, then as Postgres95)

Portions Copyright (c) 1996-2024, PostgreSQL Global Development Group
Portions Copyright (c) 1994, The Regents of the University of California

Permission to use, copy, modify, and distribute this software and its
documentation for any purpose, without fee, and without a written agreement is
hereby granted, provided that the above copyright notice and this paragraph and
the following two paragraphs appear in all copies.

IN NO EVENT SHALL THE POSTGRESQL GLOBAL DEVELOPMENT GROUP BE LIABLE TO ANY
PARTY FOR DIRECT, INDIRECT, SPECIAL, INCIDENTAL, OR CONSEQUENTIAL DAMAGES,
INCLUDING LOST PROFITS, ARISING OUT OF THE USE OF THIS SOFTWARE AND ITS
DOCUMENTATION, EVEN IF THE POSTGRESQL GLOBAL DEVELOPMENT GROUP HAS BEEN ADVISED
OF THE POSSIBILITY OF SUCH DAMAGE.

THE POSTGRESQL GLOBAL DEVELOPMENT GROUP SPECIFICALLY DISCLAIMS ANY WARRANTIES,
INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND
FITNESS FOR A PARTICULAR PURPOSE. THE SOFTWARE PROVIDED HEREUNDER IS ON AN "AS
IS" BASIS, AND THE POSTGRESQL GLOBAL DEVELOPMENT GROUP HAS NO OBLIGATIONS TO
PROVIDE MAINTENANCE, SUPPORT, UPDATES, ENHANCEMENTS, OR MODIFICATIONS.
```
