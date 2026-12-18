# REN//PLAY

A private browser-hosted Ren'Py game library. Netlify hosts the player and persistent game storage. A separate Render service runs the official Ren'Py Web build toolchain when you upload a normal project ZIP.

## What it does

- Upload a complete Ren'Py project ZIP or folder.
- Automatically build it for the browser with Ren'Py's Web target.
- Upload and store the resulting Web export in Netlify Blobs.
- Play the game in the browser without installing Ren'Py on the device doing the playing.
- Upload an already-built Web export directly; conversion is skipped.

A single `.rpy` file is not a complete game. The project must include its `game/` directory, scripts, assets, and configuration.

## Deploy the site

1. Connect this repository to Netlify using the `main` branch.
2. Keep the build settings from `netlify.toml`.
3. Add `UPLOAD_PASSWORD` to the Netlify site's environment variables.
4. Deploy the site.

## Deploy the Ren'Py builder

1. In Render, create a new Blueprint using this repository and its `render.yaml`.
2. Set the private `BUILD_PASSWORD` environment variable for the builder service. Use the same value as Netlify's `UPLOAD_PASSWORD`.
3. Wait for the Docker image to build and the service health check to pass.
4. Copy the builder service URL, such as `https://renplay-builder.example.onrender.com`.
5. Open REN//PLAY, paste that URL into the Builder URL field, and press SAVE.

The builder image downloads the official Ren'Py 8.6.2 Linux SDK and matching Web Platform Support package. To use another Ren'Py release, change `RENPY_VERSION` in `builder/Dockerfile` to a release that provides both archives.

## Build behavior

The browser sends the project ZIP to `POST /convert` with an `x-build-password` header and multipart field `project`. The worker queues the build and the page checks `GET /jobs/{jobId}` until it finishes. The built ZIP is then downloaded and stored in Netlify Blobs.

The worker locates a project directory containing a `game/` folder and Ren'Py scripts, then runs the official CLI command:

```sh
./renpy.sh launcher web_build /path/to/project --destination /path/to/output
```

The worker allows a 2 GB compressed upload, 3 GB extracted project, one build at a time, and a 30-minute default build timeout. Free hosting instances can sleep while idle and have limited memory, CPU, and disk. Very large games may require a larger Render instance. If a worker restarts during a build, that in-memory job is lost and the upload must be retried.

## Notes

Ren'Py's browser target uses WebAssembly and has browser-specific limitations, including restrictions on threading and networking. Some projects may need changes to work well on the Web target. The builder does not guarantee every desktop Ren'Py game will run in a browser.

The builder is intended for one private owner. Keep both passwords private. Uploaded game code is processed by the build worker and runs in the browser when played.
