import fs from 'node:fs/promises';
import { z } from 'zod';
import { validateFilePath } from './errors.js';

const cookiePair = z.object({ name: z.string().min(1), value: z.string() });

export async function readCookieImport(path: string) {
  const filename = validateFilePath(path);
  const input = (await fs.readFile(filename, 'utf8')).trim();
  if (!input) throw new Error('Cookie import file is empty.');
  if (input.startsWith('[')) {
    try {
      return z.array(cookiePair).min(1).parse(JSON.parse(input));
    } catch {
      throw new Error('Cookie import JSON must contain an array of cookie name and value pairs.');
    }
  }
  const command = input.replace(/[\\^]\r?\n/g, ' ');
  let header = input;
  if (/^curl\s/i.test(command)) {
    const match = command.match(/(?:^|\s)(?:-H|--header)(?:\s+|=)(['"])(cookie:\s*.*?)\1/i)
      ?? command.match(/(?:^|\s)(?:-b|--cookie)(?:\s+|=)(['"])(.*?)\1/i);
    if (!match) throw new Error('The cURL input does not contain a quoted Cookie header.');
    header = match[2];
  }
  const pairs = header.replace(/^cookie:\s*/i, '').split(';').map(piece => piece.trim()).filter(Boolean);
  if (!pairs.length) throw new Error('Cookie import has no cookie pairs.');
  return pairs.map(pair => {
    const separator = pair.indexOf('=');
    if (separator < 1) throw new Error('Cookie import contains an invalid cookie pair.');
    return { name: pair.slice(0, separator).trim(), value: pair.slice(separator + 1).trim() };
  });
}
