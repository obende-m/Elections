import { parse } from 'csv-parse/sync';
import ExcelJS from 'exceljs';
import { prisma } from '../../lib/prisma';
import { writeAuditLog } from '../../lib/audit';
import { assertElectionNotLocked } from '../../lib/electionLock';
import { organizationIdOfElection } from '../../lib/organization';
import { readElectionSettings } from '../../lib/electionSettings';
import { callingCodeFor, invalidPhoneMessage, parsePhone } from '../../lib/phoneKey';
import type { Actor } from './voter.service';

interface RawRow {
  [key: string]: unknown;
}

interface ParsedRow {
  rowNumber: number;
  membershipNumber: string;
  fullName: string;
  email?: string;
  phone?: string;
  ward?: string;
  isActive: boolean;
}

export interface ImportReport {
  totalRows: number;
  imported: Array<{ row: number; membershipNumber: string }>;
  updated: Array<{ row: number; membershipNumber: string }>;
  skipped: Array<{ row: number; membershipNumber: string; reason: string }>;
  duplicates: Array<{ row: number; membershipNumber: string }>;
  invalid: Array<{ row: number; reason: string }>;
}

const HEADER_ALIASES: Record<string, keyof ParsedRow | 'skip'> = {
  membershipnumber: 'membershipNumber',
  'membership number': 'membershipNumber',
  'membership no': 'membershipNumber',
  membershipno: 'membershipNumber',
  fullname: 'fullName',
  'full name': 'fullName',
  name: 'fullName',
  phonenumber: 'phone',
  'phone number': 'phone',
  phone: 'phone',
  emailaddress: 'email',
  'email address': 'email',
  email: 'email',
  ward: 'ward',
  group: 'ward',
  status: 'isActive',
};

/**
 * The election's own labels are accepted as column headers too (e.g. "Student ID", "Class"), so a
 * school can upload a sheet in its own words. Built per import from ElectionSettings.
 */
function aliasesFor(labels: { voterIdLabel: string; voterGroupLabel: string | null }): Record<string, keyof ParsedRow | 'skip'> {
  return {
    ...HEADER_ALIASES,
    [normalizeHeader(labels.voterIdLabel)]: 'membershipNumber',
    ...(labels.voterGroupLabel ? { [normalizeHeader(labels.voterGroupLabel)]: 'ward' as const } : {}),
  };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeHeader(header: string): string {
  return header.trim().toLowerCase();
}

function rowsFromCsv(buffer: Buffer): RawRow[] {
  return parse(buffer, { columns: true, skip_empty_lines: true, trim: true }) as RawRow[];
}

async function rowsFromExcel(buffer: Buffer): Promise<RawRow[]> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as any);
  const sheet = workbook.worksheets[0];
  if (!sheet) return [];

  const headerRow = sheet.getRow(1).values as unknown[];
  const headers = headerRow.map((h) => (typeof h === 'string' ? h : String(h ?? '')));

  const rows: RawRow[] = [];
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    const values = row.values as unknown[];
    const record: RawRow = {};
    headers.forEach((header, i) => {
      if (!header) return;
      record[header] = cellText(values[i]);
    });
    rows.push(record);
  });
  return rows;
}

/** ExcelJS returns rich objects for hyperlinks/formulas/rich text; flatten them to plain text. */
function cellText(value: unknown): unknown {
  if (value && typeof value === 'object') {
    const v = value as { text?: unknown; result?: unknown; richText?: Array<{ text: string }> };
    if (Array.isArray(v.richText)) return v.richText.map((r) => r.text).join('');
    if (v.text !== undefined) return String(v.text);
    if (v.result !== undefined) return String(v.result);
  }
  return value;
}

function coerceIsActive(value: unknown): boolean {
  if (value === undefined || value === null || value === '') return true;
  const normalized = String(value).trim().toLowerCase();
  return !['inactive', 'false', '0', 'no'].includes(normalized);
}

function parseRow(raw: RawRow, rowNumber: number, aliases: Record<string, keyof ParsedRow | 'skip'> = HEADER_ALIASES, idLabel = 'membership number'): { row?: ParsedRow; error?: string } {
  const mapped: Partial<ParsedRow> = {};
  for (const [key, value] of Object.entries(raw)) {
    const field = aliases[normalizeHeader(key)];
    if (!field || field === 'skip') continue;
    if (field === 'isActive') {
      mapped.isActive = coerceIsActive(value);
    } else {
      (mapped as any)[field] = value === undefined || value === null ? '' : String(value).trim();
    }
  }

  const membershipNumber = mapped.membershipNumber?.trim();
  const fullName = mapped.fullName?.trim();

  if (!membershipNumber) return { error: `Missing ${idLabel}` };
  if (!fullName) return { error: 'Missing full name' };
  if (mapped.email && !EMAIL_RE.test(mapped.email)) return { error: `Invalid email: ${mapped.email}` };

  return {
    row: {
      rowNumber,
      membershipNumber,
      fullName,
      email: mapped.email || undefined,
      phone: mapped.phone || undefined,
      ward: mapped.ward || undefined,
      isActive: mapped.isActive ?? true,
    },
  };
}

/**
 * Imports voters from a CSV or XLSX buffer. Each row is applied as its own create/update so a
 * large file doesn't hold one long-running transaction; the summary report is built as rows are
 * processed and a single audit log entry captures the whole batch.
 */
export async function importVoters(
  electionId: string,
  file: { buffer: Buffer; originalname: string; mimetype: string },
  actor: Actor,
  req?: import('express').Request
): Promise<ImportReport> {
  await assertElectionNotLocked(electionId);
  const organizationId = await organizationIdOfElection(electionId);
  const settings = readElectionSettings((await prisma.election.findUniqueOrThrow({ where: { id: electionId }, select: { settings: true } })).settings);
  const aliases = aliasesFor(settings);
  const callingCode = await callingCodeFor(organizationId);

  const isExcel = /\.xlsx$/i.test(file.originalname) || file.mimetype.includes('sheet');
  const rawRows = isExcel ? await rowsFromExcel(file.buffer) : rowsFromCsv(file.buffer);

  const report: ImportReport = { totalRows: rawRows.length, imported: [], updated: [], skipped: [], duplicates: [], invalid: [] };
  const seenInFile = new Set<string>();
  // Two voters on one roll never share a phone number (D-034): phone key -> the row that used it.
  const phonesInFile = new Map<string, { row: number; membershipNumber: string }>();

  for (let i = 0; i < rawRows.length; i++) {
    const rowNumber = i + 2; // account for the header row
    const { row, error } = parseRow(rawRows[i], rowNumber, aliases, settings.voterIdLabel.toLowerCase());

    if (error || !row) {
      report.invalid.push({ row: rowNumber, reason: error ?? 'Invalid row' });
      continue;
    }

    if (seenInFile.has(row.membershipNumber)) {
      report.duplicates.push({ row: rowNumber, membershipNumber: row.membershipNumber });
      continue;
    }
    seenInFile.add(row.membershipNumber);

    const existing = await prisma.voter.findUnique({
      where: { electionId_membershipNumber: { electionId, membershipNumber: row.membershipNumber } },
    });

    // Stored as the full international number (D-035); a number that cannot exist is reported, not guessed.
    const parsedPhone = parsePhone(row.phone, callingCode);
    if (parsedPhone.kind === 'invalid') {
      report.invalid.push({ row: rowNumber, reason: invalidPhoneMessage(row.phone!, callingCode) });
      continue;
    }
    const phoneKey = parsedPhone.kind === 'valid' ? parsedPhone.e164 : null;
    row.phone = phoneKey ?? undefined;
    if (phoneKey) {
      const earlier = phonesInFile.get(phoneKey);
      if (earlier) {
        report.invalid.push({ row: rowNumber, reason: `Phone number ${row.phone} is also given for ${earlier.membershipNumber} (row ${earlier.row}). Each voter needs their own number.` });
        continue;
      }
      const other = await prisma.voter.findFirst({
        where: { electionId, phoneKey, ...(existing ? { id: { not: existing.id } } : {}) },
        select: { membershipNumber: true },
      });
      if (other) {
        report.invalid.push({ row: rowNumber, reason: `Phone number ${row.phone} is already used by ${other.membershipNumber} in this election. Each voter needs their own number.` });
        continue;
      }
      phonesInFile.set(phoneKey, { row: rowNumber, membershipNumber: row.membershipNumber });
    }

    if (!existing) {
      await prisma.voter.create({
        data: {
          electionId,
          organizationId,
          membershipNumber: row.membershipNumber,
          fullName: row.fullName,
          email: row.email,
          phone: row.phone,
          phoneKey,
          ward: row.ward,
          isActive: row.isActive,
        },
      });
      report.imported.push({ row: rowNumber, membershipNumber: row.membershipNumber });
      continue;
    }

    const changed =
      existing.fullName !== row.fullName ||
      (existing.email ?? undefined) !== row.email ||
      (existing.phone ?? undefined) !== row.phone ||
      (existing.ward ?? undefined) !== row.ward ||
      existing.isActive !== row.isActive;

    if (!changed) {
      report.skipped.push({ row: rowNumber, membershipNumber: row.membershipNumber, reason: 'No changes' });
      continue;
    }

    await prisma.voter.update({
      where: { id: existing.id },
      data: { fullName: row.fullName, email: row.email, phone: row.phone, phoneKey, ward: row.ward, isActive: row.isActive },
    });
    report.updated.push({ row: rowNumber, membershipNumber: row.membershipNumber });
  }

  await writeAuditLog({
    action: 'VOTER_IMPORT_COMPLETED',
    actorId: actor.id,
    actorRole: actor.role,
    actorName: actor.fullName,
    electionId,
    metadata: {
      fileName: file.originalname,
      totalRows: report.totalRows,
      imported: report.imported.length,
      updated: report.updated.length,
      skipped: report.skipped.length,
      duplicates: report.duplicates.length,
      invalid: report.invalid.length,
    },
    req,
  });

  return report;
}
