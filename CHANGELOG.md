# Changelog

## [1.3.0](https://github.com/geekitycom/outpost/compare/outpost-v1.2.0...outpost-v1.3.0) (2026-11-30)


### Features

* **markdown:** render Obsidian wikilinks ([9632e7a](https://github.com/geekitycom/outpost/commit/9632e7a86a85f0d4a2c0ddc14b8952192e151ade))
* **markdown:** render Obsidian wikilinks ([9570401](https://github.com/geekitycom/outpost/commit/9570401bce05518fa4d4fffc89e0ae07a81c9099))
* **resolve:** list index-less directories when directoryListing is on ([31084de](https://github.com/geekitycom/outpost/commit/31084de8cceaff031482fdf57230c0ac588a04d5))
* **resolve:** opt-in directory listings for folders without an index ([bb6fb0b](https://github.com/geekitycom/outpost/commit/bb6fb0b718b74c982d97d396270418eed4803b69))


### Bug Fixes

* **ci:** tag Docker images with the release version, not the prefixed git tag ([ef8db3f](https://github.com/geekitycom/outpost/commit/ef8db3ff5ecfb774e8ea80c2a40cbdd585f4765f))
* **ci:** tag Docker images with the release version, not the prefixed git tag ([1905dfb](https://github.com/geekitycom/outpost/commit/1905dfba4c5f02cdf3b5ecda26fdd5b5c0cbef17))
* **wikilinks:** prefer the match nearest the linking note ([55dece5](https://github.com/geekitycom/outpost/commit/55dece5d84a3279e455e60bcac70685b81d615b4))

## [1.2.0](https://github.com/geekitycom/outpost/compare/outpost-v1.1.2...outpost-v1.2.0) (2026-11-30)


### Features

* **admin:** serve a per-domain settings page behind Basic auth ([c14d7fe](https://github.com/geekitycom/outpost/commit/c14d7fe3f84dd19072c7a5cb98e0687fa5044e40))
* **auth:** add scrypt password hashing and Basic auth check ([8a8a527](https://github.com/geekitycom/outpost/commit/8a8a527e3e0629e222574714d18076e5cdfac817))
* **cli:** add hash-password to generate admin passwordHash values ([b0b6de7](https://github.com/geekitycom/outpost/commit/b0b6de709631d6bf9192d2729cf5e7368423689f))
* **config:** parse, merge, and write the per-domain admin block ([2247e38](https://github.com/geekitycom/outpost/commit/2247e38a1cfd64c436aafa39172e44c547ca0861))
* **markdown:** serve raw Markdown via ?format=md and advertise it with rel=alternate ([5daedf0](https://github.com/geekitycom/outpost/commit/5daedf0c19974e78af00d77763716afcae07c6f1))
* **webdav:** serve a per-domain WebDAV endpoint configured in config.json and the admin page ([4141919](https://github.com/geekitycom/outpost/commit/41419198f4d0871492d978c41a850815c895fdf1))
* **webdav:** support byte ranges, full-depth PROPFIND, PUT ETags, and dot-files ([ce472a2](https://github.com/geekitycom/outpost/commit/ce472a2a26e1d406534c1205acf3202011507777))


### Bug Fixes

* **auth:** verify passwords with async scrypt so logins don't block the event loop ([d3e041e](https://github.com/geekitycom/outpost/commit/d3e041e03a8f30f95a92fa569446ff9b22298eaf))

## [1.1.2](https://github.com/geekitycom/outpost/compare/outpost-v1.1.1...outpost-v1.1.2) (2026-10-23)


### Bug Fixes

* **deps:** patch npm audit findings and Node October 2026 CVEs ([1f08a79](https://github.com/geekitycom/outpost/commit/1f08a79f0c523953453c72c7885e1bd5ba68ccff))

## [1.1.1](https://github.com/geekitycom/outpost/compare/outpost-v1.1.0...outpost-v1.1.1) (2026-07-11)


### Bug Fixes

* repair Docker prod install, version drift, and bare startup ([4c46aa7](https://github.com/geekitycom/outpost/commit/4c46aa7d6cebe54b728014256f91d896ce3bc11e))

## [1.1.0](https://github.com/geekitycom/outpost/compare/outpost-v1.0.0...outpost-v1.1.0) (2026-07-10)


### Features

* add centered logo and noindex meta to default page ([df54c4b](https://github.com/geekitycom/outpost/commit/df54c4bcb350644ddbac3a69afb34ff870ac91c5))
* advertise raw OPML via alternate link and XML badge ([786da52](https://github.com/geekitycom/outpost/commit/786da52b2f23bfcf6bbeba70f0fd193ce3822f3f))
* cascade file/template resolution with Eta templating ([d0b1dfd](https://github.com/geekitycom/outpost/commit/d0b1dfd087b0e4c01589e490165150a4cbce3619))
* link OPML feed headline to htmlUrl and RSS tag to xmlUrl ([4ce2aba](https://github.com/geekitycom/outpost/commit/4ce2aba66d54a424cd6f70429d56298150eed75e))
* shared Eta layout with externalized, cacheable CSS and favicons ([3b34295](https://github.com/geekitycom/outpost/commit/3b34295f0ed1444f496e3fcef2b7488f9b474a8c))
