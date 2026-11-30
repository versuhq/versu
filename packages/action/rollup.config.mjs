// See: https://rollupjs.org/introduction/

import commonjs from '@rollup/plugin-commonjs'
import nodeResolve from '@rollup/plugin-node-resolve'
import typescript from '@rollup/plugin-typescript'

const config = {
  input: 'src/index.ts',
  output: {
    file: 'dist/index.cjs',
    format: 'cjs',
    sourcemap: true,
    inlineDynamicImports: true
  },
  onwarn(warning, warn) {
    // Suppress circular dependency warnings from node_modules
    if (
      warning.code === 'CIRCULAR_DEPENDENCY' &&
      warning.ids?.some(id => id.includes('node_modules'))
    ) {
      return
    }
    // Suppress top-level `this` warnings from node_modules: the @actions/*
    // packages ship as ES modules compiled with TypeScript's __awaiter
    // helper, which checks `this` at the top of each file. In an ES module
    // that `this` is undefined either way, so the rewrite is harmless.
    if (
      warning.code === 'THIS_IS_UNDEFINED' &&
      warning.id?.includes('node_modules')
    ) {
      return
    }
    // Suppress misplaced pure-annotation warnings from node_modules: zod's
    // source has comments that mention `@__PURE__` in prose, which Rollup
    // reads as annotations it can't apply and removes. Dropping a comment
    // doesn't change the bundle.
    if (
      warning.code === 'INVALID_ANNOTATION' &&
      warning.id?.includes('node_modules')
    ) {
      return
    }
    warn(warning)
  },
  plugins: [
    typescript(),
    nodeResolve({ 
      exportConditions: ['node', 'default'],
      browser: false,
      preferBuiltins: true 
    }),
    commonjs()
  ]
}

export default config