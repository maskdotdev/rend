# Publish Rend on Cloudflare

[rend.unyth.com](https://rend.unyth.com/) runs on the `rend-unyth` Worker. [Wrangler](../wrangler.jsonc) attaches only that hostname. It serves files from `.rend/site/release/public`. The root domain and the other subdomains have separate deployments.

## Publish on push

For an Apple silicon checkout with the prerequisites below and a signed-in Wrangler, run `node site/cloud/push.mjs install` once. A push of site or engine inputs to `origin/main` arms the local Git hooks. After Git confirms the matching remote update, they build that exact commit in a temporary clone, deploy to Cloudflare and check the public file hashes. An unpushed edit cannot appear in the upload. The remote branch is checked again immediately before deployment.

No GitHub runner is involved. Changes to CSS, HTML and unbundled browser scripts reuse the checked game outputs and refresh the Studio archive. Changes to the engine, games, bundled player or build tools rebuild the local exhibits. Changes to the Quiver export inputs also rebuild its verified catalog. `https://rend.unyth.com/release.json` names the revision served on that request. Wait for the final `Live and verified` message. During a rollout some connections can still return older files. The verifier rechecks only the failed URLs, up to four times, and saves the cache only when every file matches.

These hooks belong to the checkout. Install them on another publishing Mac before pushing from it. A merge on the GitHub website does not run local hooks. After a failed deployment or an external merge, fetch the latest main and run `node site/cloud/push.mjs retry`. A failed delivery does not undo a successful Git push. Rerun the installer when changing the hook implementation. It preserves unrelated hooks.

## What runs where

| Feature | Public site | [Local Studio](../README.md) |
| --- | --- | --- |
| Foxfire, Driftline, Riftfall, the sword scene, Quiver, Grand Siege and Lab | Rend modules run in the browser | Same browser players |
| Studio edits | Match both source files against four compiled combinations for each stage game and 24 for Quiver. Other edits can be saved in the browser. | Compile arbitrary edits on loopback |
| Bot comparison | Browser workers play new campaigns. The opening comparison is a recorded native run. | Native campaign worker |
| Game downloads | Create a single offline HTML file for each stage game. Verify the matching Quiver web or Apple silicon build before saving it | Package the running stage game or compile the edited Quiver project |
| Rollback | Recheck the game and frame hashes from three recorded launches | Sign, install, update, withdraw and launch in a disposable environment |

The public build has no compiler service, credentials or key store. Keep the development server on loopback. The public game and the Studio kit use the self-contained Grand Siege player. Keep the separate source artwork and generated packing workspace private.

## Build a release

Use the [local setup](../README.md) in a full Rend checkout on an Apple silicon Mac. The release builder needs the Mac packaging tools, Playwright Chromium and WebKit, and the assets used by the local Siege packer. Run the commands below from the repository root. Start `npm start --prefix site` in a separate terminal and leave it running. Restart it after any changes to build inputs.

```sh
npm test --prefix site
node --test site/cloud/launcher.test.mjs site/cloud/verify.test.mjs
node site/cloud/variants.mjs
node site/cloud/local-kit.mjs
node site/cloud/assemble.mjs
```

- [Variants](variants.mjs) compiles each supported combination. It compares both exports over 100 seeds and records three Chromium launches. A completed entry can be reused. If the compiler, platform tools or packaging dependencies change, move `.rend/site/release/verified` aside before rebuilding.
- [Local kit](local-kit.mjs) starts from the checked-out Git revision and copies selected Studio files. Confirm that revision is available when building from a shallow checkout. The ZIP includes `START HERE.md`. Extract it to a clean folder and follow those instructions to test the actual download.
- [Assembly](assemble.mjs) writes only the listed files, checks the build receipts, and saves the asset hashes in `.rend/site/release/assets.json` outside the web root. Review the manifest before deploying. Earlier outputs stay under `.rend/site/release/previous-*/`.

## Check the exact upload

Start the local Cloudflare preview in a separate terminal.

```sh
npm exec --yes --package wrangler@4.177.0 -- wrangler dev --local --config site/wrangler.jsonc --ip 127.0.0.1 --port 8789
```

Run these checks with the preview still running.

```sh
unset REND_SITE_URL
node site/cloud/check.mjs
node site/cloud/downloads.test.mjs
node site/cloud/catalog.test.mjs
PORT=8789 npm test --prefix site
npm exec --yes --package wrangler@4.177.0 -- wrangler deploy --config site/wrangler.jsonc --dry-run
```

The file check compares the root and every public file, checks headers and tests unavailable paths. The download check opens the setup instructions, checks the Studio archive, and exercises a damaged game download and retry in both browsers. The damage is simulated in the browser test only. The catalog check plays all 24 builds on seed 2, compares final game states in both browsers and checks their exports and rollback records.

## Release and verify

Use a Wrangler session with access to `unyth.com`. Verify the Worker name and custom domain in the configuration. The following command updates the live site. Keep the printed version ID with a copy of the release manifest.

```sh
npm exec --yes --package wrangler@4.177.0 -- wrangler deploy --config site/wrangler.jsonc --message "Publish the tested Rend website"
```

Verify the public hostname from the same checkout that built the release.

```sh
(
  export REND_SITE_URL=https://rend.unyth.com
  node site/cloud/check.mjs &&
    node site/cloud/downloads.test.mjs &&
    node site/cloud/catalog.test.mjs &&
    npm test --prefix site
)
```

If a deployment needs to be reverted, use `wrangler deployments list --config site/wrangler.jsonc` to locate the last working version. Run `wrangler rollback VERSION_ID --config site/wrangler.jsonc` with that ID. Verify the restored release with its own manifest and browser tests.
