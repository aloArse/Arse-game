#!/bin/sh
# Rebuilds the headless Chromium + WebGL (SwiftShader) test environment in /tmp.
# /tmp is wiped between sessions: run this first, then `npm i pngjs --no-save`,
# then start `npx vite preview --port 4173 --host 0.0.0.0` and run the tests.
#
# Layout produced (verified working 2026-12):
#   /tmp/chromium            – @sparticuz/chromium 158 binary (npm registry)
#   /tmp/al2023/lib          – its shared libs (nss etc.)
#   /tmp/swiftshader/        – EGL/GLES/vulkan loader libs + MODERN ICD (below)
#   /tmp/vk_swiftshader_icd.json        – points at the modern driver
#   <repo>/vk_swiftshader_icd.json      – same file: Chromium's GPU process
#                                          resolves ./vk_swiftshader_icd.json
#                                          from the BROWSER CWD, so the repo
#                                          root copy is what actually gets read.
#
# Launch flags that make it work (from @sparticuz/chromium source):
#   --use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader
#   --ignore-gpu-blocklist --in-process-gpu
# --in-process-gpu is the key: the GPU thread inherits LD_LIBRARY_PATH, so the
# SwiftShader stack resolves. (Out-of-process GPU strips the environment.)
#
# Extra npm ICD (@onirenaud/swiftshader-vulkan): a modern driver drop with
# headless-surface extensions, used as the ICD target for the vulkan loader.
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

mkdir -p /tmp/cpkg && cd /tmp/cpkg
[ -d node_modules/@sparticuz/chromium ] || npm i @sparticuz/chromium
node --input-type=module -e "
import { createReadStream, createWriteStream } from 'fs';
import { createBrotliDecompress } from 'zlib';
import { pipeline } from 'stream/promises';
import { unpackTar } from 'modern-tar/fs';
const bin = '/tmp/cpkg/node_modules/@sparticuz/chromium/bin/';
const dec = async (src, dst) => { await pipeline(createReadStream(bin + src, { highWaterMark: 2 ** 22 }), createBrotliDecompress({ chunkSize: 2 ** 21 }), createWriteStream(dst, { mode: 0o700 })); return dst; };
await dec('chromium.br', '/tmp/chromium');
for (const [br, out] of [['al2023.tar.br', '/tmp/al2023'], ['fonts.tar.br', '/tmp/fonts']]) {
  const tar = await dec(br, '/tmp/' + br.replace('.br', ''));
  await pipeline(createReadStream(tar), unpackTar(out, { strict: true }));
}
// CRITICAL (per @sparticuz/chromium README): the swiftshader files must be
// extracted DIRECTLY into /tmp — next to the /tmp/chromium binary — so the
// GPU stack resolves them relative to the executable.
{
  const tar = await dec('swiftshader.tar.br', '/tmp/sw.tar');
  await pipeline(createReadStream(tar), unpackTar('/tmp', { strict: true }));
}
console.log('chromium + libs extracted');
"
chmod 755 /tmp/chromium

mkdir -p /tmp/swv && cd /tmp/swv
[ -f sw.tgz ] || curl -sL "https://registry.npmjs.org/@onirenaud/swiftshader-vulkan/-/swiftshader-vulkan-0.1.0.tgz" -o sw.tgz
[ -d package/linux-x64 ] || tar -xzf sw.tgz
cp /tmp/swv/package/linux-x64/libvk_swiftshader.so /tmp/swiftshader/libvk_swiftshader_v2.so

echo '{"file_format_version": "1.0.0", "ICD": {"library_path": "/tmp/swiftshader/libvk_swiftshader_v2.so", "api_version": "1.3.0"}}' > /tmp/vk_swiftshader_icd.json
cp /tmp/vk_swiftshader_icd.json "$ROOT/vk_swiftshader_icd.json"

echo "headless WebGL environment ready"
echo "next: cd $ROOT && npm i pngjs --no-save && npx vite preview --port 4173 --host 0.0.0.0"
