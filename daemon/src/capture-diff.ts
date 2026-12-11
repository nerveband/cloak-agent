import { createTwoFilesPatch, diffLines, FILE_HEADERS_ONLY } from 'diff';
import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';

function comparisonText(tree: string): string {
  // Preserve ref-like text inside quoted accessible names.
  const normalized = tree.replace(/"(?:\\.|[^"\\])*"| \[(?:ref=e\d+)(?:, ([^\]\n]+))?\]/g, (token, attributes?: string) =>
    token.startsWith('"') ? token : attributes ? ` [${attributes}]` : '');
  return normalized ? `${normalized.replace(/\r?\n$/, '')}\n` : '';
}

export function compareSnapshots(baseline: string, current: string) {
  const before = comparisonText(baseline);
  const after = comparisonText(current);
  const changes = diffLines(before, after, { timeout: 2000 });
  if (!changes) throw new Error('Snapshot comparison exceeded its time limit.');
  let additions = 0;
  let removals = 0;
  let unchanged = 0;
  for (const change of changes) {
    if (change.added) additions += change.count;
    else if (change.removed) removals += change.count;
    else unchanged += change.count;
  }
  const changed = additions > 0 || removals > 0;
  const diff = changed ? createTwoFilesPatch('before', 'after', before, after, undefined, undefined,
    { context: 3, headerOptions: FILE_HEADERS_ONLY, timeout: 2000 }) : '';
  if (diff === undefined) throw new Error('Snapshot comparison exceeded its time limit.');
  return { diff, additions, removals, unchanged, changed };
}

type PixelImage = Pick<PNG, 'width' | 'height' | 'data'>;

export function decodeImage(bytes: Buffer): PixelImage {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    return jpeg.decode(bytes, { maxResolutionInMP: 128, maxMemoryUsageInMB: 512 });
  }
  return PNG.sync.read(bytes);
}

export function compareImages(before: PixelImage, after: PixelImage, threshold = 0.1, generateImage = false) {
  const totalPixels = before.width * before.height;
  const expected = { width: before.width, height: before.height };
  const actual = { width: after.width, height: after.height };
  if (expected.width !== actual.width || expected.height !== actual.height) {
    return { data: { match: false, totalPixels, differentPixels: totalPixels, mismatchPercentage: 100,
      dimensionMismatch: { expected, actual } }, image: undefined };
  }

  const output = generateImage ? new PNG(expected) : undefined;
  const squaredTolerance = (threshold * 255) ** 2 * 3;
  let differentPixels = 0;
  for (let i = 0; i < before.data.length; i += 4) {
    const different = (before.data[i] - after.data[i]) ** 2 +
      (before.data[i + 1] - after.data[i + 1]) ** 2 +
      (before.data[i + 2] - after.data[i + 2]) ** 2 > squaredTolerance;
    if (different) differentPixels++;
    if (output) {
      const gray = Math.floor((before.data[i] + before.data[i + 1] + before.data[i + 2]) / 3) * 0.3;
      output.data[i] = different ? 255 : gray;
      output.data[i + 1] = output.data[i + 2] = different ? 0 : gray;
      output.data[i + 3] = 255;
    }
  }
  return {
    data: { match: differentPixels === 0, totalPixels, differentPixels,
      mismatchPercentage: differentPixels / totalPixels * 100, dimensionMismatch: null },
    image: differentPixels > 0 ? output : undefined,
  };
}
