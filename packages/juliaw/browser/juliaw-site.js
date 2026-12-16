import { catalogue } from './src/catalogue.mjs';
import { kitFiles } from './src/kit-files.mjs';

// Placeholder pending the owner's distribution domain.
export const defaultMirror = 'https://dist.juliawasm.org/';
export const mirrors = [defaultMirror];

export const defaultDistribution = 'julia-repl';
export const shellRevision = '0.1.0-2';
export const shell = ['', ...kitFiles];
export { catalogue };
