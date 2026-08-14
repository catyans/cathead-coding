import { defineConfig } from 'tsup'

export default defineConfig({
  entry: {
    cli: 'src/cli.tsx',
    runtime: 'src/bridge/runtime.ts',
  },
  format: ['esm'],
  target: 'node22',
  platform: 'node',
  clean: true,
  dts: false,
  sourcemap: true,
  splitting: false,
  banner: { js: '#!/usr/bin/env node' },
  external: [/^@deepseek-ai\//],
})
