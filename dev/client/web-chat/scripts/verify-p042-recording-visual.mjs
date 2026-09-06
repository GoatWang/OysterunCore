import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';

const REFERENCE_PATH = new URL(
  '../test-fixtures/p042/recording-composer-reference-full.png',
  import.meta.url
);
const REFERENCE_SHA256 = 'dc73d399b6456d87165622ac43b467e97ffc9271adecc07a464ebd062dcb7a9c';
const REFERENCE_CROP = Object.freeze({ x: 17, y: 704, width: 554, height: 68 });
const MAX_DIFF_RATIO = 0.42;

function argument(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : null;
}

function crop(source, { x, y, width, height }) {
  const output = new PNG({ width, height });
  PNG.bitblt(source, output, x, y, width, height, 0, 0);
  return output;
}

function resize(source, width, height) {
  const output = new PNG({ width, height });
  for (let y = 0; y < height; y += 1) {
    const sourceY = Math.min(source.height - 1, Math.floor(((y + 0.5) * source.height) / height));
    for (let x = 0; x < width; x += 1) {
      const sourceX = Math.min(source.width - 1, Math.floor(((x + 0.5) * source.width) / width));
      const sourceOffset = (sourceY * source.width + sourceX) * 4;
      const outputOffset = (y * width + x) * 4;
      source.data.copy(output.data, outputOffset, sourceOffset, sourceOffset + 4);
    }
  }
  return output;
}

const actualPath = argument('--actual');
if (!actualPath) {
  throw new Error(
    'Usage: node scripts/verify-p042-recording-visual.mjs --actual <composer-element.png> [--diff <diff.png>]'
  );
}
const referenceBytes = readFileSync(REFERENCE_PATH);
const referenceSha = createHash('sha256').update(referenceBytes).digest('hex');
if (referenceSha !== REFERENCE_SHA256) {
  throw new Error('P042 full reference screenshot identity changed');
}
const reference = crop(PNG.sync.read(referenceBytes), REFERENCE_CROP);
const actual = resize(
  PNG.sync.read(readFileSync(actualPath)),
  REFERENCE_CROP.width,
  REFERENCE_CROP.height
);
const diff = new PNG({
  width: REFERENCE_CROP.width,
  height: REFERENCE_CROP.height,
});
const differentPixels = pixelmatch(
  reference.data,
  actual.data,
  diff.data,
  REFERENCE_CROP.width,
  REFERENCE_CROP.height,
  {
    threshold: 0.2,
    includeAA: false,
    alpha: 0.35,
  }
);
const totalPixels = REFERENCE_CROP.width * REFERENCE_CROP.height;
const diffRatio = differentPixels / totalPixels;
const diffPath = argument('--diff');
if (diffPath) writeFileSync(diffPath, PNG.sync.write(diff));
const result = {
  reference_full_path: REFERENCE_PATH.pathname,
  reference_sha256: referenceSha,
  reference_crop: REFERENCE_CROP,
  actual_path: actualPath,
  normalized_size: {
    width: REFERENCE_CROP.width,
    height: REFERENCE_CROP.height,
  },
  different_pixels: differentPixels,
  diff_ratio: Number(diffRatio.toFixed(6)),
  max_diff_ratio: MAX_DIFF_RATIO,
  pass: diffRatio <= MAX_DIFF_RATIO,
};
console.log(JSON.stringify(result, null, 2));
if (!result.pass) process.exitCode = 1;
