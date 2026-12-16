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
type SupplierSuggestions = { document_number: string; document_date: string; credit?: NonNullable<ReturnType<typeof readSupplierCreditFields>> };
const blank = (): SupplierSuggestions => ({ document_number: '', document_date: '' });
let active = 0;

const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const longDate = /^(\d{1,2})\s+(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{4})$/i;
function dateValue(raw: string) {
  const uk = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw);
  const words = longDate.exec(raw);
  const iso = uk ? [uk[3], uk[2], uk[1]].join('-') : words
    ? [words[3], String(months.indexOf(words[2]!.slice(0, 3).toLowerCase()) + 1).padStart(2, '0'), words[1]!.padStart(2, '0')].join('-') : raw;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return '';
  const date = new Date(iso + 'T00:00:00Z');
  return Number.isFinite(date.valueOf()) && date.toISOString().startsWith(iso) ? iso : '';
}

export function readSupplierFields(text: string) {
  const numbers = new Set<string>(), dates = new Set<string>();
  for (const line of text.split(/\r?\n/).map(value => value.trim())) {
    const number = /^(?:invoice|bill|credit(?: note)?|document)\s*(?:number\b|no\b\.?|#)\s*:?\s*([A-Z0-9][A-Z0-9./_-]{0,63})$/i.exec(line);
    const date = /^(?:(?:invoice|bill|credit(?: note)?|issue|document)\s+)?date\s*:\s*(.+)$/i.exec(line);
    if (number) numbers.add(number[1]!);
    if (date) dates.add(dateValue(date[1]!));
  }
  return { document_number: single(numbers), document_date: single(dates) };
}

function single(values: Iterable<string>) {
  const unique = new Set(values);
  return unique.size === 1 ? [...unique][0]! : '';
}

const supplierLine = /^supplier(?: name)?\s*:\s*(.{1,160})$/i;
const creditAgainst = /^credit against\s+([A-Z0-9][A-Z0-9./_-]{0,63})\s*:\s*(.{1,180})$/i;
const billReference = /^(?:original (?:bill|invoice)(?: (?:number|no\.?|reference))?|against (?:bill|invoice))\s*:\s*([A-Z0-9][A-Z0-9./_-]{0,63})$/i;
const structuredItem = /^item\s*:\s*(.{1,160}?)\s*\|\s*qty\s*:?\s*((?:0|[1-9]\d{0,5})(?:\.\d{1,4})?)\s*\|\s*unit\s*:?\s*(?:GBP\s*|£\s*)?((?:0|[1-9]\d{0,7})(?:\.\d{1,4})?)\s*\|\s*VAT\s*:?\s*(\d{1,2}(?:\.\d{1,4})?)%$/i;

function amount(text: string, label: string) {
  const pattern = new RegExp(`\\b${label}\\s*:?\\s*(?:GBP\\s*|£\\s*)([0-9]{1,10}(?:,[0-9]{3})*)\\.([0-9]{2})(?![0-9.])`, 'gi');
  return single([...text.matchAll(pattern)].map(match => BigInt(match[1]!.replaceAll(',', '') + match[2]).toString()));
}

export type SupplierCreditEvidence = {
  supplier: string;
  originalNumber: string;
  reason: string;
  lineItems: { description: string; quantity: string; unitPrice?: string; vatRate: string }[];
  net: string;
  vat: string;
  gross: string;
};

export function readSupplierCreditFields(text: string) {
  const lines = text.split(/\r?\n/).map(line => line.trim());
  const against = lines.map(line => creditAgainst.exec(line)).filter(match => match !== null);
  if (!against.length && !(lines.some(line => billReference.test(line)) &&
      lines.some(line => /^(?:supplier )?credit note(?:\s|$)/i.test(line)))) return null;

  // Compact supplier credits may print the number and issue date on separate,
  // unlabelled lines. A bill or invoice label describes the original, so it
  // cannot supply the credit's identity.
  const labelledNumbers = lines.filter(line => /^(?:credit(?: note)?|document)\s*(?:number\b|no\b\.?|#)/i.test(line));
  const labelledDates = lines.filter(line => /^(?:(?:credit(?: note)?|issue|document)\s+)?date\s*:/i.test(line));
  const bareNumbers = lines.filter(line => /^(?:[A-Z0-9]+-)?(?:CREDIT|CN)[-/#][A-Z0-9][A-Z0-9./_-]{0,51}$/i.test(line));
  const bareDates = lines.map(dateValue).filter(Boolean);
  const documentNumber = single([...labelledNumbers.map(line => readSupplierFields(line).document_number), ...bareNumbers]);
  const documentDate = single([...labelledDates.map(line => readSupplierFields(line).document_date), ...bareDates]);
  if (!documentNumber || !documentDate) return { documentNumber, documentDate, evidence: null };

  const supplierLabels = lines.filter(line => /^supplier(?: name)?\s*:/i.test(line));
  const supplier = single(supplierLabels.map(line => supplierLine.exec(line)?.[1] ?? ''));
  const originalNumber = single([...against.map(match => match[1]!), ...lines.flatMap(line => billReference.exec(line)?.[1] ?? [])]);
  const reason = single([...against.map(match => match[2]!), ...lines.flatMap(line => /^reason\s*:\s*(.{1,180})$/i.exec(line)?.[1] ?? [])]);
  const net = amount(text, 'net');
  const vat = amount(text, 'VAT(?:\\s+[0-9]{1,2}(?:\\.[0-9]{1,4})?%)?');
  const gross = amount(text, 'total');
  const lineItems: SupplierCreditEvidence['lineItems'] = [];
  const itemLines = lines.filter(line => /^item\s*:/i.test(line));
  for (const line of itemLines) {
    const item = structuredItem.exec(line);
    if (!item || lineItems.length >= 50) return { documentNumber, documentDate, evidence: null };
    lineItems.push({ description: item[1]!, quantity: item[2]!, unitPrice: item[3]!, vatRate: item[4]! });
  }
  if (!itemLines.length) {
    const returned = /^(\d{1,6}(?:\.\d{1,4})?)\s+units?\s+returned$/i.exec(reason);
    const rate = single([...text.matchAll(/\bVAT\s+([0-9]{1,2}(?:\.[0-9]{1,4})?)%/gi)].map(match => match[1]!));
    if (returned && rate) lineItems.push({ description: '', quantity: returned[1]!, vatRate: rate });
  }
  if (!originalNumber || !reason || (supplierLabels.length && !supplier) || !lineItems.length ||
      !net || !vat || !gross || BigInt(net) + BigInt(vat) !== BigInt(gross) || gross === '0') {
    return { documentNumber, documentDate, evidence: null };
  }
  const evidence: SupplierCreditEvidence = { supplier, originalNumber, reason, lineItems, net, vat, gross };
  return { documentNumber, documentDate, evidence };
}

function documentSuggestions(text: string): SupplierSuggestions {
  const basic = readSupplierFields(text);
  const credit = readSupplierCreditFields(text);
  return credit ? { ...basic, credit } : basic;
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
      if (text.trim()) return documentSuggestions(text);
      image = join(dir, 'page.png');
      await read(['pdftoppm', '-f', '1', '-l', '1', '-singlefile', '-scale-to', '1800', '-png', source, join(dir, 'page')]);
    }
    return documentSuggestions(confidentLines(await read(['tesseract', image, 'stdout', '-l', 'eng', '--psm', '6', 'tsv'])));
  } catch {
    return blank();
  } finally {
    try { if (dir) await rm(dir, { recursive: true, force: true }); } finally { active--; }
  }
}
