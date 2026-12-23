import { catalogue } from './src/catalogue.mjs';
import { kitFiles } from './src/kit-files.mjs';

export const defaultMirror = 'https://wasm-dist.julialang.workers.dev/';
export const mirrors = [defaultMirror];

export const defaultDistribution = 'julia-repl';
export const shellRevision = '0.2.4-2';
export const shell = ['', ...kitFiles];
export { catalogue };
