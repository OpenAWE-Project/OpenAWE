import { resolve } from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    outDir: 'dist-lib',
    emptyOutDir: false,
    sourcemap: true,
    lib: {
      entry: resolve(__dirname, 'src/index.ts'),
      name: 'DuMalEngine',
      fileName: 'dumalengine',
      formats: ['es', 'umd'],
    },
    rollupOptions: {
      external: ['three', /^three\/.*/],
      output: {
        globals: {
          three: 'THREE',
          'three/examples/jsm/controls/OrbitControls.js': 'THREE',
          'three/examples/jsm/loaders/GLTFLoader.js': 'THREE',
          'three/examples/jsm/loaders/DDSLoader.js': 'THREE',
          'three/examples/jsm/postprocessing/ShaderPass.js': 'THREE',
          'three/examples/jsm/utils/SkeletonUtils.js': 'THREE',
        },
      },
    },
  },
});
