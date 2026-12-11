import { z } from 'zod';

export const maxFlowBody = 2 * 1024 * 1024;
type Kind = 'null' | 'array' | 'object' | 'boolean' | 'number' | 'string';
export type Shape = Kind | { array: Shape | null } | { object: Record<string, Shape> };
export const shapeSchema: z.ZodType<Shape> = z.lazy(() => z.union([
  z.enum(['null', 'array', 'object', 'boolean', 'number', 'string']),
  z.object({ array: shapeSchema.nullable() }),
  z.object({ object: z.record(z.string(), shapeSchema) }),
]));

export function signature(value: unknown, depth = 3): Shape {
  if (value === null) return 'null';
  if (Array.isArray(value)) return depth ? { array: value.length ? signature(value[0], depth - 1) : null } : 'array';
  if (value && typeof value === 'object') {
    return depth ? { object: Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, child]) => [key, signature(child, depth - 1)])) } : 'object';
  }
  return typeof value as Kind;
}

function kind(shape: Shape): Kind {
  return typeof shape === 'string' ? shape : 'array' in shape ? 'array' : 'object';
}

export function shapeMismatch(expected: Shape, actual: Shape, path = 'response', optionalCounts = false): string | undefined {
  const from = kind(expected);
  const to = kind(actual);
  if (from === 'null' || to === 'null') return;
  if (from !== to) return `${path} changed from ${from} to ${to}`;
  if (typeof expected === 'string' || typeof actual === 'string') return;
  if ('array' in expected && 'array' in actual && expected.array && actual.array) {
    return shapeMismatch(expected.array, actual.array, `${path}[]`, optionalCounts);
  }
  if ('object' in expected && 'object' in actual) {
    for (const [key, child] of Object.entries(expected.object)) {
      const keyPath = `${path}.${key}`;
      if (!Object.hasOwn(actual.object, key)) {
        if (optionalCounts && kind(child) === 'number') continue;
        return `key '${keyPath}' is missing`;
      }
      const mismatch = shapeMismatch(child, actual.object[key], keyPath, optionalCounts);
      if (mismatch) return mismatch;
    }
  }
}

export function mainList(value: unknown): unknown[] | undefined {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== 'object') return;
  const direct = Object.values(value).find(Array.isArray);
  if (direct) return direct;
  for (const child of Object.values(value)) {
    const list = mainList(child);
    if (list) return list;
  }
}

export async function boundedBody(headers: Record<string, string>, read: () => Promise<Buffer>): Promise<string> {
  if (Number(headers['content-length']) > maxFlowBody) throw new Error('Flow response exceeds 2 MiB');
  const body = await read();
  if (body.length > maxFlowBody) throw new Error('Flow response exceeds 2 MiB');
  return body.toString('utf8');
}
