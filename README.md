# REN//PLAY

A browser-hosted Ren'Py Web library. Netlify hosts the site and API; Netlify Blobs stores uploaded game files across deploys. Visitors upload a whole folder or ZIP and launch compatible Web builds in the browser.

## Deploy

1. Connect this repository to a Netlify site and use the `main` branch.
2. Build settings are supplied in `netlify.toml`: publish directory `public`, functions directory `netlify/functions`.
3. In Netlify, open Site configuration / Environment variables and add `UPLOAD_PASSWORD` with a long, private password.
4. Trigger a deploy. Uploads stay disabled until this variable exists.
5. Open the deployed site over HTTPS and enter the upload password to import games.

The GitHub repository connection alone does not create a Netlify site. If this repository is already linked to a Netlify site, pushing to main should trigger a deploy.

## Import a game

Use the Ren'Py Launcher to build the project with the Web (Beta) target. Upload the generated Web output folder or its ZIP. The runner checks for index.html and a Ren'Py Web payload such as game.data, game.zip, or game.js.

Raw .rpy, .rpyc, and .py project sources are not directly executable in browsers. This site does not execute uploaded Python on its server.

## Storage and streaming

Files are split into 2 MiB chunks and persisted in the site-wide Netlify Blobs store. The service worker fetches chunks and streams large assets back to the browser, avoiding a single huge Function response. Project limit is 2 GiB and 12,000 files. Netlify Function request/response limits still apply to each individual chunk, which is why chunks are deliberately small.

## Security

Uploads require the UPLOAD_PASSWORD environment variable. Do not publish that password. Uploaded Web builds execute in visitors' browsers, so only import games you trust. This starter is intended for a private personal library, not an open public upload service. Add user accounts, per-user authorization, quotas, moderation, and a separate origin for untrusted public uploads before opening it to everyone.

Netlify Blobs is persistent key-value storage; game assets are read through the site's Functions. Review Netlify's current storage and Functions limits and usage before hosting large libraries.
