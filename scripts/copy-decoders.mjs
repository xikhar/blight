// Copies the Draco + Basis (KTX2) decoders out of three's examples into public/libs
// so GLTFLoader can load compressed assets without hitting a CDN.
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const libs = join(root, 'node_modules/three/examples/jsm/libs');
const out = join(root, 'public/libs');
if (existsSync(libs)) {
  mkdirSync(out, { recursive: true });
  cpSync(join(libs, 'draco/gltf'), join(out, 'draco'), { recursive: true });
  cpSync(join(libs, 'basis'), join(out, 'basis'), { recursive: true });
  console.log('[copy-decoders] draco + basis -> public/libs');
} else {
  console.warn('[copy-decoders] three not installed yet, skipping');
}
