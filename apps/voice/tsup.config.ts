import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/server.ts'],
  format: ['esm'],
  target: 'node20',
  outDir: 'dist',
  clean: true,
  // @estate/shared ships as TypeScript source: bundle it, keep npm dependencies external.
  noExternal: [/^@estate\//],
});
