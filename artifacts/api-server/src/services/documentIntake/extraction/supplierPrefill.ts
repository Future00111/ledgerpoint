import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { CaptureMediaType } from '../evidence';

const run = promisify(execFile);
// The existing Replit and CI Python runtimes provide POSIX limits without
// another system package. exec replaces the limiter, so timeout kills the reader.
const limitReader = [
  'import os, resource, sys',
  'for key, bound in [(resource.RLIMIT_AS, 536870912), (resource.RLIMIT_CPU, 4), (resource.RLIMIT_FSIZE, 16777216), (resource.RLIMIT_CORE, 0)]: resource.setrlimit(key, (bound, bound))',
  'os.execvp(sys.argv[1], sys.argv[1:])',
].join('\n');
const blank = () => ({ document_number: '', document_date: '' });
let active = 0;

function dateValue(raw: string) {
  const uk = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw);
  const iso = uk ? [uk[3], uk[2], uk[1]].join('-') : raw;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return '';
  const date = new Date(iso + 'T00:00:00Z');
  return Number.isFinite(date.valueOf()) && date.toISOString().startsWith(iso) ? iso : '';
}

export function readSupplierFields(text: string) {
  const numbers = new Set<string>(), dates = new Set<string>();
  for (const line of text.split(/\r?\n/).map(value => value.trim())) {
    const number = /^(?:invoice|bill|credit(?: note)?|document)\s*(?:number\b|no\b\.?|#)\s*:?\s*([A-Z0-9][A-Z0-9./_-]{0,63})$/i.exec(line);
    const date = /^(?:(?:invoice|bill|credit(?: note)?|issue|document)\s+)?date\s*:\s*(\S+)$/i.exec(line);
    if (number) numbers.add(number[1]!);
    if (date) dates.add(dateValue(date[1]!));
  }
  return { document_number: numbers.size === 1 ? [...numbers][0]! : '',
    document_date: dates.size === 1 ? [...dates][0]! : '' };
}

// Drop the whole OCR line when Tesseract is unsure of any word in it.
function confidentLines(tsv: string) {
  const lines = new Map<string, { words: string[]; readable: boolean }>();
  for (const row of tsv.split('\n')) {
    const cells = row.split('\t');
    if (cells[0] !== '5' || cells.length !== 12) continue;
    const key = cells.slice(1, 5).join('/');
    const line = lines.get(key) ?? { words: [], readable: true };
    line.readable &&= Number(cells[10]) >= 85;
    line.words.push(cells[11]!);
    lines.set(key, line);
  }
  return Array.from(lines.values(), line => line.readable ? line.words.join(' ') : '').join('\n');
}

// Read the first page only. Each native reader inherits fixed resource limits,
// a private working directory and no application credentials.
export async function supplierPrefill(bytes: Buffer, media: CaptureMediaType) {
  if (active >= 2 || !bytes.length || bytes.length > 5 * 1024 * 1024) return blank();
  active++;
  let dir: string | undefined;
  try {
    dir = await mkdtemp(join(tmpdir(), 'supplier-prefill-'));
    const source = join(dir, 'upload');
    await writeFile(source, bytes, { mode: 0o600 });
    const read = async (args: string[]) => (await run('python3', ['-I', '-c', limitReader, ...args], { cwd: dir, env: { PATH: process.env.PATH, LANG: 'C', OMP_THREAD_LIMIT: '1' },
      timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 })).stdout;
    let image = source;
    if (media === 'application/pdf') {
      const text = await read(['pdftotext', '-f', '1', '-l', '1', '-layout', source, '-']);
      if (text.trim()) return readSupplierFields(text);
      image = join(dir, 'page.png');
      await read(['pdftoppm', '-f', '1', '-l', '1', '-singlefile', '-scale-to', '1800', '-png', source, join(dir, 'page')]);
    }
    return readSupplierFields(confidentLines(await read(['tesseract', image, 'stdout', '-l', 'eng', '--psm', '6', 'tsv'])));
  } catch {
    return blank();
  } finally {
    try { if (dir) await rm(dir, { recursive: true, force: true }); } finally { active--; }
  }
}
