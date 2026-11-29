// Convenience ESM entry. The Hermes Desktop app loads `plugin.js` (see manifest.json "entry");
// this re-exports the same default so imports/documentation that expect `index.js` resolve too.
export { default } from './plugin.js'
