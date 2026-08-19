import { defineConfig } from 'tsdown'

const clientExternals = [
  'react',
  'react/jsx-runtime',
  '@deepseek-ai/dsh-client-runtime/client',
  '@deepseek-ai/dsh-client-ui-layout/client',
]

export default defineConfig([
  { name: 'dsh-fleet/host', entry: { index: 'src/index.ts' }, outDir: 'dist-host', format: 'esm', platform: 'node', target: 'es2023', fixedExtension: false, dts: false, clean: false },
  { name: 'dsh-fleet/testing', entry: { testing: 'src/testing.ts' }, outDir: 'dist-testing', format: 'esm', platform: 'node', target: 'es2023', fixedExtension: false, dts: false, clean: false },
  {
    name: 'dsh-fleet/agent', entry: { agent: 'src/agent/cli.ts' }, outDir: 'dist-agent',
    format: 'esm', platform: 'node', target: 'es2023', fixedExtension: false, dts: false, clean: false,
    deps: { alwaysBundle: ['semver', 'yaml'], onlyBundle: ['semver', 'yaml'] },
  },
  {
    name: 'dsh-fleet/client', entry: { client: 'src/client/index.tsx' }, outDir: 'dist-client',
    format: 'cjs', platform: 'browser', target: 'es2022', fixedExtension: false, dts: false, sourcemap: true, clean: false,
    deps: { neverBundle: clientExternals, alwaysBundle: (id: string) => !clientExternals.includes(id) },
    outputOptions: {
      entryFileNames: 'client.js',
      banner: 'window.__ModuleLoader__.load({ id: \"dsh-fleet\", factory: (require) => {',
      footer: 'return module.exports; } });',
      intro: 'var module = { exports: {} }; var exports = module.exports;',
    },
  },
  {
    name: 'dsh-fleet/platform', entry: { platform: 'src/platform/cli.ts' }, outDir: 'dist-platform',
    format: 'esm', platform: 'node', target: 'es2023', fixedExtension: false, dts: false, clean: false,
    deps: { alwaysBundle: ['yaml'], onlyBundle: ['yaml'] },
  },
  {
    name: 'dsh-fleet/platform-console', entry: { 'platform-console': 'src/platform-console/index.tsx' }, outDir: 'dist-platform-console',
    format: 'esm', platform: 'browser', target: 'es2022', fixedExtension: false, dts: false, clean: false,
    deps: { alwaysBundle: ['react', 'react-dom', 'react/jsx-runtime', 'lucide-react', 'react-markdown', 'remark-gfm'] },
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  },
])
