# Third-party code in this folder

| Package | Version | Licence | File | sha256 |
|---|---|---|---|---|
| three | 0.187.0 | MIT | `three.module.min.js` | `d33239fe3c6cd112037b5a7c011cc359de047a471618c9c7c2a5d21bcbf556ce` |

`three.module.min.js` is not the stock build: it is a minified, tree-shaken ES module of only the three.js exports this feature uses,
copied byte for byte from the design prototype, which built it with esbuild 0.28.2 from the unmodified `three@0.187.0` sources
(`build/three.module.js` sha256 `104f56145899722094556490d787aae0617cc2fc3382f31df02d724ea1aee341`,
`build/three.core.js` sha256 `613e370f76638fdef83926642bf256dc9615684922de1ce1f63a8583e5d78578`).
It contains no network, storage, `eval` or fingerprinting calls and is only ever loaded through `await import()` after a WebGL2 context exists.

Licence text: `LICENSE-three.txt` (sha256 `8b378ebe60e2fe500158cb0ac71cb5e8b7d92953c2abcc63a0eb90499653b5bc`).

`three.module.min.d.ts` is hand-written and declares only the surface this feature calls; keep it in step with the bundle's export list.
