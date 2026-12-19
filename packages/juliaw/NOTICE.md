# Notices

`browser/host/` contains the browser dependency closure from [julia-wasi-host](https://github.com/pankgeorg/julia-wasi-host). The source revision and SHA-256 values are in `browser/host/HOST.json`. For the two browser modules adapted for split-image staging, `upstreamFiles` records the original hashes and `files` records the shipped hashes. The host licence is in `browser/host/LICENSE.md`. When copying the contents of `browser/` to a site, both files are in `host/`.

Distributions carry their own third-party notices. Include these when you mirror a distribution.

The Node runner in `node/host/` uses the same revision. See `node/host/HOST.json` for the upstream files and hashes and `node/host/LICENSE.md` for the licence. The other modules there reuse the portable code in `browser/host/` and apply the CLI’s guest network policy at link time.
