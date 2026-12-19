import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import * as XLSX from 'xlsx';
import {
  FileSpreadsheet,
  Upload,
  X,
  AlertCircle,
  CheckCircle2,
  Building2,
  Calendar,
  Loader2,
  Lock,
} from 'lucide-react';
import {
  OpbMortgageService,
  OpbMortgageRecord,
  OPB_BANK_NAME,
  OPB_MORTGAGES_COLLECTION,
  invalidateOpbMortgageCache,
  normalizeOpbTypeOfMortgage,
  normalizeOpbPaymentStatus,
  normalizePrnPaymentStatus,
  validateOpbRequiredFields,
  splitOpbPrns,
} from '../../../services/opbMortgageService';
import {
  createMortgageDuplicateIndex,
  isPaymentStatusValue,
  isPlaceholderPrn,
  mergeMissingMortgageFields,
  MortgageDuplicateMatch,
  resolveEffectivePrnStatus,
} from '../../../utils/mortgageDuplicate';
import { DEFAULT_FIRM_BRANCHES } from '../banks/bankConfigs';
import {
  derivePeriodFromInstructionDate,
  canonicalizeBankBranch,
  mergeDistinctBankBranches,
} from '../../../utils/mortgagePeriod';
import {
  getEffectiveUser,
  isUserAdmin,
  canModifyFtbOrOpbMortgages,
  resolveBranchMeta,
} from '../../../lib/supabase';

export interface OpbImportExcelModalProps {
  defaultMonth?: string;
  defaultYear?: number;
  initialFile?: File | null;
  existingBankBranches?: string[];
  currentUser?: any;
  userPermissions?: any;
  onClose: () => void;
  onSuccess: (meta?: {
    count?: number;
    cloudSaved?: boolean;
    cloudSavedCount?: number;
    failedCount?: number;
    cloudError?: string;
  }) => void;
}

const normalizeHeader = (val: any): string =>
  String(val ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[:*#()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

const cleanFloat = (val: any): number => {
  if (val === null || val === undefined || val === '') return 0;
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  const cleaned = String(val)
    .replace(/ugx/gi, '')
    .replace(/,/g, '')
    .replace(/\s+/g, '')
    .trim();
  const parsed = parseFloat(cleaned);
  return Number.isFinite(parsed) ? parsed : 0;
};

const pad2 = (n: number): string => String(n).padStart(2, '0');

const parseExcelDate = (val: any): string => {
  if (val === null || val === undefined || val === '') return '';
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return `${val.getFullYear()}-${pad2(val.getMonth() + 1)}-${pad2(val.getDate())}`;
  }
  if (typeof val === 'number' && Number.isFinite(val) && val > 20000 && val < 90000) {
    const parsed = XLSX.SSF.parse_date_code(val);
    if (parsed && parsed.y && parsed.m && parsed.d) {
      return `${parsed.y}-${pad2(parsed.m)}-${pad2(parsed.d)}`;
    }
  }
  const str = String(val).trim();
  if (!str) return '';
  const isoMatch = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoMatch) {
    return `${isoMatch[1]}-${pad2(Number(isoMatch[2]))}-${pad2(Number(isoMatch[3]))}`;
  }
  const dmyMatch = str.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/);
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const month = Number(dmyMatch[2]);
    let year = Number(dmyMatch[3]);
    if (year < 100) year += year >= 70 ? 1900 : 2000;
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${year}-${pad2(month)}-${pad2(day)}`;
    }
    if (day >= 1 && day <= 12 && month >= 1 && month <= 31) {
      return `${year}-${pad2(day)}-${pad2(month)}`;
    }
  }
  const nativeDate = new Date(str);
  if (!Number.isNaN(nativeDate.getTime())) {
    return `${nativeDate.getFullYear()}-${pad2(nativeDate.getMonth() + 1)}-${pad2(nativeDate.getDate())}`;
  }
  return str;
};

interface OpbSheetData {
  sheetName: string;
  rows: any[][];
  startRowNumber: number;
}

function extractExactSheetRows(ws: XLSX.WorkSheet): { rows: any[][]; startRowNumber: number } {
  const rows = XLSX.utils.sheet_to_json<any[]>(ws, {
    header: 1,
    defval: '',
    raw: true,
    blankrows: true,
  }) as any[][];
  const ref = ws['!ref'];
  if (!ref) return { rows, startRowNumber: 1 };
  const range = XLSX.utils.decode_range(ref);
  for (let r = range.s.r; r <= range.e.r; r += 1) {
    const rowIdx = r - range.s.r;
    const row = rows[rowIdx];
    if (!Array.isArray(row)) continue;
    for (let c = range.s.c; c <= range.e.c; c += 1) {
      const cellAddr = XLSX.utils.encode_cell({ r, c });
      const cell = ws[cellAddr];
      if (!cell) continue;
      const colIdx = c - range.s.c;
      if (cell.t === 'n' && typeof cell.w === 'string') {
        const formatted = cell.w.trim();
        if (/^0\d+$/.test(formatted)) {
          row[colIdx] = formatted;
        }
      }
    }
  }
  return { rows, startRowNumber: range.s.r + 1 };
}

function extractOpbRecordsFromSheets(
  sheets: OpbSheetData[],
  options: {
    sheetSelection: string;
    firmBranchStation: string;
    branchId: string;
    assignedLawyerName: string;
    assignedLawyerId: string;
    splitSlashPrns: boolean;
    knownBankBranches?: string[];
  }
): any[] {
  const knownBranches = [...(options.knownBankBranches || [])];
  const knownBranchLookup = new Map<string, string>();
  knownBranches.forEach((b) => {
    const k = String(b || '').trim().toLowerCase();
    if (k && !knownBranchLookup.has(k)) knownBranchLookup.set(k, b);
  });
  const selectedSheets =
    options.sheetSelection === 'ALL'
      ? sheets
      : sheets.filter((s) => s.sheetName === options.sheetSelection);

  const headerDetectKeys = new Set([
    'prn',
    'prn no',
    'prn no.',
    'prn number',
    'payment reference',
    'payment reference number',
    'name',
    'client name',
    'client_name',
    'borrower',
    'borrower name',
    'borrower_name',
    'client / borrower name',
    'mortgagor',
    'mortgagor name',
    'customer name',
    'date of instruction',
    'date of instructions',
    'date_of_instruction',
    'type of mortgage',
    'status of payment',
  ]);

  const allRecords: any[] = [];

  for (const sheet of selectedSheets) {
    const rows = sheet.rows;
    if (!Array.isArray(rows) || rows.length === 0) continue;

    let headerRowIndex = 0;
    let bestScore = -1;
    for (let r = 0; r < Math.min(20, rows.length); r += 1) {
      const normalizedCells = (rows[r] || []).map((c) => normalizeHeader(c));
      let score = 0;
      for (const cell of normalizedCells) {
        if (!cell) continue;
        if (
          headerDetectKeys.has(cell) ||
          cell.includes('borrower') ||
          cell.includes('prn') ||
          cell.includes('instruction') ||
          cell.includes('type of mortgage') ||
          cell.includes('status of payment') ||
          (cell.includes('client') && cell.includes('name'))
        ) {
          score += 1;
        }
      }
      if (score > bestScore && score > 0) {
        bestScore = score;
        headerRowIndex = r;
      }
    }

    const headers = (rows[headerRowIndex] || []).map((h) => normalizeHeader(h));
    const stripHeaderPrefix = (h: string): string => h.replace(/^\d+[\.\)\-\s]+/, '').trim();
    const strippedHeaders = headers.map(stripHeaderPrefix);
    const exactPrnHeaders = [
      'prn',
      'prn no',
      'prn no.',
      'prn number',
      'payment reference',
      'payment reference number',
      'payment ref',
      'mortgage no',
      'mortgage no.',
      'mortgage_no',
      'rim no',
      'rim no.',
      'rim_no',
      'file no',
      'ref no',
      'reference no',
    ].map((c) => normalizeHeader(c));
    const isExcludedPrnHeader = (h: string): boolean => {
      if (!h) return true;
      if (
        h.includes('status') ||
        h.includes('paid') ||
        h.includes('unpaid') ||
        h.includes('date') ||
        h.includes('amount') ||
        h.includes('remark') ||
        h.includes('comment') ||
        h.includes('note') ||
        h.includes('fee') ||
        h.includes('total') ||
        h.includes('vat')
      ) {
        return true;
      }
      if (h.includes('payment') && !h.includes('payment ref') && !h.includes('payment reference')) {
        return true;
      }
      return false;
    };
    let prnColIdx = -1;
    for (const candidate of exactPrnHeaders) {
      const idx = headers.findIndex(
        (h, colIdx) => h === candidate || strippedHeaders[colIdx] === candidate
      );
      if (idx !== -1) {
        prnColIdx = idx;
        break;
      }
    }
    if (prnColIdx === -1) {
      for (const kw of ['prn', 'payment ref', 'mortgage no', 'rim']) {
        const idx = headers.findIndex(
          (h, colIdx) =>
            !isExcludedPrnHeader(h) &&
            (h.includes(kw) || strippedHeaders[colIdx].includes(kw))
        );
        if (idx !== -1) {
          prnColIdx = idx;
          break;
        }
      }
    }

    const exactPaymentStatusHeaders = [
      'status of payment',
      'status_of_payment',
      'payment status',
      'payment_status',
      'paid/unpaid',
      'paid / unpaid',
      'status',
    ].map((c) => normalizeHeader(c));
    let statusOfPaymentColIdx = -1;
    for (const candidate of exactPaymentStatusHeaders) {
      const idx = headers.findIndex(
        (h, colIdx) =>
          !h.includes('prn') &&
          (h === candidate || strippedHeaders[colIdx] === candidate)
      );
      if (idx !== -1) {
        statusOfPaymentColIdx = idx;
        break;
      }
    }
    if (statusOfPaymentColIdx === -1) {
      statusOfPaymentColIdx = headers.findIndex(
        (h, colIdx) =>
          h &&
          !h.includes('prn') &&
          !h.includes('date') &&
          !h.includes('amount') &&
          (h.includes('status of payment') ||
            h.includes('payment status') ||
            h.includes('paid/unpaid') ||
            h.includes('paid / unpaid') ||
            strippedHeaders[colIdx] === 'payment')
      );
    }

    // Detect if the matched PRN column actually holds shifted Paid/Unpaid values across data rows
    let shiftedPaymentStatusColIdx = -1;
    if (prnColIdx !== -1) {
      let paymentStatusHits = 0;
      let realPrnHits = 0;
      for (let rIdx = headerRowIndex + 1; rIdx < rows.length; rIdx += 1) {
        const cellVal = rows[rIdx]?.[prnColIdx];
        if (cellVal === undefined || cellVal === null || String(cellVal).trim() === '') continue;
        if (isPaymentStatusValue(cellVal)) {
          paymentStatusHits += 1;
        } else if (!isPlaceholderPrn(cellVal)) {
          realPrnHits += 1;
        }
      }
      if (paymentStatusHits > 0 && realPrnHits === 0) {
        shiftedPaymentStatusColIdx = prnColIdx;
        let reassignedIdx = -1;
        for (const neighborIdx of [prnColIdx - 1, prnColIdx + 1]) {
          if (neighborIdx < 0 || neighborIdx >= headers.length) continue;
          if (headers[neighborIdx]) continue; // only inspect unnamed/merged adjacent columns
          let neighborPrnHits = 0;
          let neighborPayStatusHits = 0;
          for (let rIdx = headerRowIndex + 1; rIdx < rows.length; rIdx += 1) {
            const cellVal = rows[rIdx]?.[neighborIdx];
            if (cellVal === undefined || cellVal === null || String(cellVal).trim() === '') continue;
            if (isPaymentStatusValue(cellVal)) {
              neighborPayStatusHits += 1;
            } else if (!isPlaceholderPrn(cellVal)) {
              neighborPrnHits += 1;
            }
          }
          if (neighborPrnHits > 0 && neighborPayStatusHits === 0) {
            reassignedIdx = neighborIdx;
            break;
          }
        }
        prnColIdx = reassignedIdx;
      }
    }

    for (let i = headerRowIndex + 1; i < rows.length; i += 1) {
      const row = rows[i];
      if (!Array.isArray(row) || row.length === 0) continue;
      const hasContent = row.some((c) => c !== undefined && c !== null && String(c).trim() !== '');
      if (!hasContent) continue;
      const excelRowNumber = (sheet.startRowNumber || 1) + i;

      const getVal = (exactCandidates: string[], partialKeywords: string[] = []): any => {
        for (const candidate of exactCandidates) {
          const target = normalizeHeader(candidate);
          const idx = headers.indexOf(target);
          if (idx !== -1 && row[idx] !== undefined && row[idx] !== null && String(row[idx]).trim() !== '') {
            return row[idx];
          }
        }
        for (const kw of partialKeywords) {
          const idx = headers.findIndex((h) => h && h.includes(kw));
          if (idx !== -1 && row[idx] !== undefined && row[idx] !== null && String(row[idx]).trim() !== '') {
            return row[idx];
          }
        }
        return null;
      };

      const rawBorrower = getVal(
        [
          'Client / Borrower Name',
          'Borrower Name',
          'borrower_name',
          'Borrower',
          'Client Name',
          'client_name',
          "Client's Name",
          'Name of Client',
          'Name',
          'Mortgagor',
          'Mortgagor Name',
          'mortgagor_name',
          'Customer Name',
          'Applicant',
          'Applicant Name',
        ],
        ['borrower', 'mortgagor', 'client name']
      );
      const borrowerName = rawBorrower ? String(rawBorrower).trim() : '';
      if (borrowerName && /^(total|grand total|sub ?total|totals)$/i.test(borrowerName)) {
        continue;
      }

      const rawPrnCell = prnColIdx !== -1 ? row[prnColIdx] : null;
      const rescuedStatusFromPrnCell = isPaymentStatusValue(rawPrnCell)
        ? String(rawPrnCell).trim()
        : null;
      const rawPrn =
        rawPrnCell !== undefined && rawPrnCell !== null && !isPlaceholderPrn(rawPrnCell)
          ? rawPrnCell
          : null;
      const prnParts = splitOpbPrns(rawPrn);
      const prn = prnParts.join(' / ');

      const rawDateInstruction = getVal(
        [
          'Date of Instruction',
          'Date of Instructions',
          'date_of_instruction',
          'date_of_instructions',
          'Instruction Date',
          'Instructions Date',
          'DOI',
          'Date of Receipt',
          'date_of_receipt',
          'Date Received',
          'Receipt Date',
          'Date',
        ],
        ['instruction', 'receipt']
      );
      const dateOfInstruction = parseExcelDate(rawDateInstruction);

      const rawBankBranch = getVal(
        [
          'Bank Branch Station',
          'bank_branch_station',
          'Bank Branch',
          'Bank Handling Branch',
          'Branch Station',
          'Branch',
          'Client Branch',
        ],
        ['bank branch', 'branch']
      );
      const rawBankBranchTrimmed = rawBankBranch ? String(rawBankBranch).trim() : '';
      const rawBankBranchLower = rawBankBranchTrimmed.toLowerCase();
      const bankBranchStation = rawBankBranchTrimmed
        ? knownBranchLookup.get(rawBankBranchLower) ||
          canonicalizeBankBranch(rawBankBranchTrimmed, knownBranches)
        : '';
      if (bankBranchStation) {
        const canonicalLower = bankBranchStation.toLowerCase();
        if (!knownBranchLookup.has(canonicalLower)) {
          knownBranchLookup.set(canonicalLower, bankBranchStation);
          knownBranches.push(bankBranchStation);
        }
      }

      const rawFirmBranch = getVal(
        [
          'MK Firm Branch',
          'MK Firm Branch (MK Office)',
          'Firm Branch Station',
          'Firm Branch',
          'MK Office',
          'MK Branch',
          'firm_branch_station',
          'branch_name',
        ],
        ['firm branch', 'mk office', 'mk branch']
      );
      const rawBranchId = getVal(['branch_id', 'Firm Branch ID'], []);
      const resolvedFirmBranchName = rawFirmBranch
        ? String(rawFirmBranch).trim()
        : options.firmBranchStation;
      const resolvedFirmMeta = resolveBranchMeta(
        rawBranchId ? String(rawBranchId).trim() : options.branchId,
        resolvedFirmBranchName
      );

      const rawDesc = getVal(
        [
          'Property Description',
          'Property Description / Description',
          'property_description',
          'Description',
          'Description of Property',
          'Security Description',
          'Title Particulars',
          'Particulars',
          'Collateral',
          'Property',
        ],
        ['property', 'description', 'security', 'collateral']
      );
      const propertyDescription = rawDesc ? String(rawDesc).trim() : '';

      const loanAmount = cleanFloat(
        getVal(
          ['Loan Amount', 'Loan Amount (UGX)', 'loan_amount', 'Loan amount', 'Facility Amount', 'Principal', 'Amount'],
          ['loan']
        )
      );

      const rawTypeOfMortgage = getVal(
        ['Type of mortgage', 'Type of Mortgage', 'type_of_mortgage', 'Mortgage Type'],
        ['type of mortgage', 'mortgage type']
      );
      const typeOfMortgage = normalizeOpbTypeOfMortgage(rawTypeOfMortgage);

      const stampDuty = cleanFloat(getVal(['Stamp Duty', 'stamp_duty'], ['stamp']));
      const extraCopies = cleanFloat(getVal(['Extra Copies', 'extra_copies'], ['extra cop']));
      const registrationFee = cleanFloat(
        getVal(['Registration', 'Registration Fee', 'Registration Fees', 'Reg Fee', 'registration_fee'], ['registrat'])
      );
      const otherFees = cleanFloat(
        getVal(['Other', 'Other Fees', 'Other Disbursements', 'other_fees', 'Sundry'], ['other'])
      );
      const bankCharges = cleanFloat(
        getVal(['Bank Charges', 'Bank Charge', 'bank_charges'], ['bank charge'])
      );
      const transport = cleanFloat(getVal(['Transport', 'transport', 'Logistics'], ['transport']));

      let rawTotalDisb = getVal(
        [
          'Total Disbursements',
          'Total Disbursements (UGX)',
          'Total Disbursement',
          'Total Disbursement (UGX)',
          '13. Total Disbursements',
          '13. Total Disbursements (UGX)',
          'total_disbursements',
          'total_disbursement',
          'Total Disb',
          'Total Disb.',
          'Total Disb (UGX)',
          'Disbursements Total',
          'Disbursements',
          'Disbursements (UGX)',
          'Disbursement',
          'Disbursement (UGX)',
          'Statutory Disbursements',
          'Registry Disbursements',
        ],
        ['total disbursement', 'total_disbursement', 'total disb']
      );
      if (rawTotalDisb === null) {
        const disbIdx = headers.findIndex((h) => {
          if (!h || h.includes('other')) return false;
          const spaced = h.replace(/_/g, ' ');
          return (
            spaced.includes('disbursement') ||
            spaced === 'disb' ||
            spaced === 'disb.' ||
            spaced.startsWith('disb ')
          );
        });
        if (
          disbIdx !== -1 &&
          row[disbIdx] !== undefined &&
          row[disbIdx] !== null &&
          String(row[disbIdx]).trim() !== ''
        ) {
          rawTotalDisb = row[disbIdx];
        }
      }
      const computedDisb = stampDuty + extraCopies + registrationFee + otherFees + bankCharges + transport;
      const importedTotalDisb = rawTotalDisb !== null ? cleanFloat(rawTotalDisb) : null;
      const totalDisbursements =
        importedTotalDisb !== null && (importedTotalDisb > 0 || computedDisb === 0)
          ? importedTotalDisb
          : computedDisb;

      const legalFees = cleanFloat(
        getVal(['Legal Fees', '14. Legal Fees', '14. Legal Fees (UGX)', 'Legal Fee', 'legal_fees'], ['legal fee'])
      );
      const rawVat = getVal(
        ['VAT 18%', '15. VAT 18%', '15. VAT 18% (UGX)', 'VAT (18%)', '18% VAT', 'VAT', 'vat_18'],
        ['vat']
      );
      const vat18 = rawVat !== null ? cleanFloat(rawVat) : legalFees > 0 ? Math.round(legalFees * 0.18) : 0;

      const rawGrandTotal = getVal(
        ['Grand Total', '16. Grand Total', '16. Grand Total (UGX)', 'grand_total', 'Total Bill'],
        ['grand total']
      );
      const computedGrand = totalDisbursements + legalFees + vat18;
      const importedGrandTotal = rawGrandTotal !== null ? cleanFloat(rawGrandTotal) : null;
      const grandTotal =
        importedGrandTotal !== null && (importedGrandTotal > 0 || computedGrand === 0)
          ? importedGrandTotal
          : computedGrand;

      const amountPaid = cleanFloat(
        getVal(['Amount Paid', 'Amount Paid (UGX)', 'amount_paid', 'Paid Amount', 'Amount Settled'], ['amount paid'])
      );

      const dateOfPayment = parseExcelDate(
        getVal(['Date of Payment', '17. Date of Payment', 'date_of_payment', 'Payment Date', 'Date Paid'], ['date of payment', 'payment date'])
      );
      const dateOfReturn = parseExcelDate(
        getVal(['Date of Return', '18. Date of Return', 'date_of_return', 'Return Date', 'Date Returned'], ['return'])
      );
      const rawComments = getVal(
        [
          'Comments / Remarks',
          'Comments/Remarks',
          '19. Comments / Remarks',
          'Comments',
          '19. Comments',
          'comments',
          'comments_remarks',
          'Comment',
          'Remarks',
          'remarks',
          'Notes',
          'notes',
        ],
        ['comment', 'remark', 'note']
      );
      const comments = rawComments ? String(rawComments).trim() : '';

      let rawStatusOfPayment: any = null;
      if (
        statusOfPaymentColIdx !== -1 &&
        row[statusOfPaymentColIdx] !== undefined &&
        row[statusOfPaymentColIdx] !== null &&
        String(row[statusOfPaymentColIdx]).trim() !== ''
      ) {
        rawStatusOfPayment = row[statusOfPaymentColIdx];
      }
      if (
        rawStatusOfPayment === null &&
        shiftedPaymentStatusColIdx !== -1 &&
        row[shiftedPaymentStatusColIdx] !== undefined &&
        row[shiftedPaymentStatusColIdx] !== null &&
        String(row[shiftedPaymentStatusColIdx]).trim() !== ''
      ) {
        rawStatusOfPayment = row[shiftedPaymentStatusColIdx];
      }
      if (rawStatusOfPayment === null && rescuedStatusFromPrnCell) {
        rawStatusOfPayment = rescuedStatusFromPrnCell;
      }
      if (rawStatusOfPayment === null) {
        const unnamedPayStatusIdx = row.findIndex(
          (cell, colIdx) =>
            (!headers[colIdx] || headers[colIdx].includes('payment') || headers[colIdx].includes('status')) &&
            !headers[colIdx]?.includes('prn status') &&
            isPaymentStatusValue(cell)
        );
        if (unnamedPayStatusIdx !== -1) {
          rawStatusOfPayment = row[unnamedPayStatusIdx];
        }
      }
      const statusOfPayment = normalizeOpbPaymentStatus(
        rawStatusOfPayment,
        amountPaid,
        grandTotal,
        dateOfPayment
      );

      const rawPrnStatus = getVal(
        [
          'PRN Status',
          'prn_status',
          'PRN_Status',
          'Payment status PRN',
          'Payment Status PRN',
          'PRN Payment Status',
          'Payment Status (PRN)',
          'payment_status_prn',
        ],
        ['prn status', 'payment status prn', 'prn payment status']
      );
      const prnStatus = resolveEffectivePrnStatus(prn, rawPrnStatus);

      const rawYear = getVal(['Record Year', 'record_year', 'Year'], []);
      const rawMonth = getVal(['Month Sheet', 'month_sheet', 'Month'], []);
      const derivedPeriod = derivePeriodFromInstructionDate(
        dateOfInstruction,
        dateOfInstruction,
        rawMonth,
        rawYear
      );

      const rowTextJoined = row
        .map((c) => String(c ?? '').trim())
        .filter(Boolean)
        .join(' ');
      if (!borrowerName && prnParts.length === 0) {
        if (!propertyDescription && !loanAmount && !grandTotal) continue;
        if (/\b(grand\s*total|sub\s*total|totals?)\b/i.test(rowTextJoined)) continue;
      }

      const baseRecord = {
        bank_name: OPB_BANK_NAME,
        client_bank_name: OPB_BANK_NAME,
        record_year: derivedPeriod.record_year,
        month_sheet: derivedPeriod.month_sheet,
        source_sheet: sheet.sheetName,
        date_of_instruction: dateOfInstruction,
        date_of_receipt: dateOfInstruction,
        bank_branch_station: bankBranchStation,
        firm_branch_station: resolvedFirmBranchName || resolvedFirmMeta.name,
        branch_id: resolvedFirmMeta.id,
        branch_name: resolvedFirmBranchName || resolvedFirmMeta.name,
        borrower_name: borrowerName,
        property_description: propertyDescription,
        loan_amount: loanAmount,
        type_of_mortgage: typeOfMortgage,
        stamp_duty: stampDuty,
        extra_copies: extraCopies,
        registration_fee: registrationFee,
        other_fees: otherFees,
        bank_charges: bankCharges,
        transport,
        total_disbursements: totalDisbursements,
        legal_fees: legalFees,
        vat_18: vat18,
        grand_total: grandTotal,
        amount_paid: amountPaid,
        status_of_payment: statusOfPayment,
        prn_status: prnStatus,
        date_of_payment: dateOfPayment,
        date_of_return: dateOfReturn,
        comments,
        department: 'Banking & Securities',
        assigned_lawyer_name: options.assignedLawyerName,
        assigned_lawyer_id: options.assignedLawyerId,
        _rowIndex: excelRowNumber,
        _sourceRowNumber: excelRowNumber,
      };

      if (options.splitSlashPrns && prnParts.length > 1) {
        prnParts.forEach((singlePrn, partIdx) => {
          allRecords.push({
            ...baseRecord,
            prn: singlePrn,
            _splitPart: partIdx + 1,
            _splitTotal: prnParts.length,
            _originalPrn: prn,
            _splitSlashPrns: true,
            _alreadySplitPrn: true,
          });
        });
      } else {
        allRecords.push({
          ...baseRecord,
          prn,
          _splitPart: 1,
          _splitTotal: 1,
          _splitSlashPrns: options.splitSlashPrns,
        });
      }
    }
  }

  return allRecords;
}

export const OpbImportExcelModal: React.FC<OpbImportExcelModalProps> = ({
  initialFile = null,
  existingBankBranches = [],
  currentUser,
  userPermissions,
  onClose,
  onSuccess,
}) => {

  const effectiveUser = useMemo(() => getEffectiveUser(currentUser), [currentUser]);
  const isGlobalAdmin = isUserAdmin(effectiveUser);
  const canImportMortgages = useMemo(
    () => canModifyFtbOrOpbMortgages(effectiveUser),
    [effectiveUser]
  );
  const canSelectAnyBranch = isGlobalAdmin || canImportMortgages;

  const assignedBranchMeta = useMemo(
    () =>
      resolveBranchMeta(
        effectiveUser?.branchId || currentUser?.branchId,
        effectiveUser?.branchName || currentUser?.branchName
      ),
    [effectiveUser?.branchId, effectiveUser?.branchName, currentUser?.branchId, currentUser?.branchName]
  );

  const firmBranchOptions = useMemo(() => {
    const map = new Map<string, { id: string; name: string }>();
    DEFAULT_FIRM_BRANCHES.forEach((b) => map.set(b.name.toLowerCase(), b));
    if (assignedBranchMeta.name && !map.has(assignedBranchMeta.name.toLowerCase())) {
      map.set(assignedBranchMeta.name.toLowerCase(), assignedBranchMeta);
    }
    return Array.from(map.values());
  }, [assignedBranchMeta]);

  const [firmBranchStation, setFirmBranchStation] = useState<string>(() => assignedBranchMeta.name);

  const [fileName, setFileName] = useState<string>('');
  const [sheets, setSheets] = useState<OpbSheetData[]>([]);
  const [sheetSelection, setSheetSelection] = useState<string>('ALL');
  const [splitSlashPrns, setSplitSlashPrns] = useState<boolean>(true);
  const [importing, setImporting] = useState<boolean>(false);
  const [progressMsg, setProgressMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [existingRecords, setExistingRecords] = useState<OpbMortgageRecord[]>([]);
  const [loadingExistingRecords, setLoadingExistingRecords] = useState<boolean>(canImportMortgages);
  const [liveRecordsReady, setLiveRecordsReady] = useState<boolean>(false);
  const [parseVersion, setParseVersion] = useState<number>(0);
  const loadedInitialFileRef = useRef<File | null>(null);
  const liveFetchSeqRef = useRef<number>(0);
  const fileLoadSeqRef = useRef<number>(0);
  const isMountedRef = useRef<boolean>(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const loadLiveExistingRecords = useCallback(async (): Promise<OpbMortgageRecord[]> => {
    if (!canImportMortgages) {
      if (isMountedRef.current) {
        setExistingRecords([]);
        setLoadingExistingRecords(false);
        setLiveRecordsReady(true);
      }
      return [];
    }
    const seq = ++liveFetchSeqRef.current;
    if (isMountedRef.current) {
      setLoadingExistingRecords(true);
      setLiveRecordsReady(false);
      setExistingRecords([]);
    }
    invalidateOpbMortgageCache();
    try {
      const liveRows = await OpbMortgageService.fetchOpbMortgages(effectiveUser, {
        forceRefresh: true,
        includeMetadata: false,
      });
      const verifiedRows = Array.isArray(liveRows) ? liveRows : [];
      if (isMountedRef.current && seq === liveFetchSeqRef.current) {
        setExistingRecords(verifiedRows);
        setLiveRecordsReady(true);
        setLoadingExistingRecords(false);
      }
      return verifiedRows;
    } catch (err) {
      console.warn('[OpbImportExcelModal] Unable to load live OPB records from PocketBase:', err);
      if (isMountedRef.current && seq === liveFetchSeqRef.current) {
        setExistingRecords([]);
        setLiveRecordsReady(true);
        setLoadingExistingRecords(false);
      }
      return [];
    }
  }, [canImportMortgages, effectiveUser]);

  useEffect(() => {
    if (!canImportMortgages) return;
    if (initialFile) return; // handleFileLoad awaits live PocketBase records directly for initialFile
    void loadLiveExistingRecords();
  }, [canImportMortgages, initialFile, loadLiveExistingRecords]);

  const assignedLawyerName = String(currentUser?.name || effectiveUser?.name || '').trim();
  const assignedLawyerId =
    currentUser?.id && !String(currentUser.id).startsWith('user-') ? String(currentUser.id) : '';

  const knownBankBranches = useMemo(
    () => mergeDistinctBankBranches(existingBankBranches, OpbMortgageService.getKnownBankBranches()),
    [existingBankBranches]
  );

  const parsedRecords = useMemo(() => {
    if (sheets.length === 0) return [];
    const targetBranchName = canSelectAnyBranch ? firmBranchStation : assignedBranchMeta.name;
    const targetBranchMeta = resolveBranchMeta(
      canSelectAnyBranch ? undefined : assignedBranchMeta.id,
      targetBranchName
    );
    return extractOpbRecordsFromSheets(sheets, {
      sheetSelection,
      firmBranchStation: targetBranchName || targetBranchMeta.name,
      branchId: targetBranchMeta.id,
      assignedLawyerName,
      assignedLawyerId,
      splitSlashPrns,
      knownBankBranches,
    });
  }, [
    sheets,
    parseVersion,
    sheetSelection,
    firmBranchStation,
    assignedBranchMeta.id,
    assignedBranchMeta.name,
    canSelectAnyBranch,
    assignedLawyerName,
    assignedLawyerId,
    splitSlashPrns,
    knownBankBranches,
  ]);

  const splitPrnSummary = useMemo(() => {
    let sourceRowsWithSlash = 0;
    let totalExpandedRecords = 0;
    parsedRecords.forEach((rec) => {
      if ((rec._splitTotal || 1) > 1) {
        totalExpandedRecords += 1;
        if (rec._splitPart === 1) sourceRowsWithSlash += 1;
      }
    });
    return { sourceRowsWithSlash, totalExpandedRecords };
  }, [parsedRecords]);

  // Pre-index live PocketBase records once in a Map/Set so sheet/option changes never re-scan O(n) register rows
  const existingRegisterIndex = useMemo(
    () => createMortgageDuplicateIndex(existingRecords),
    [existingRecords]
  );

  const { newRecords, updateRecords, invalidRecords, duplicateRecords, actionableRecords } = useMemo(() => {
    const fresh: any[] = [];
    const updates: Array<{
      record: any;
      rowNum: number;
      existingId: string;
      filledFieldLabels: string[];
      match: MortgageDuplicateMatch;
    }> = [];
    const invalid: Array<{ record: any; rowNum: number; missing: string[] }> = [];
    const duplicates: Array<{
      record: any;
      rowNum: number;
      match: MortgageDuplicateMatch;
      shortLabel: string;
      reason: string;
    }> = [];
    const actionable: any[] = [];

    if (!liveRecordsReady || loadingExistingRecords) {
      return {
        newRecords: fresh,
        updateRecords: updates,
        invalidRecords: invalid,
        duplicateRecords: duplicates,
        actionableRecords: actionable,
      };
    }

    const uploadIndex = createMortgageDuplicateIndex([]);
    const handledRegisterIds = new Set<string>();
    const isMultiSheetSelection = sheetSelection === 'ALL' && sheets.length > 1;

    parsedRecords.forEach((rec, idx) => {
      const rowNum = Number(rec?._sourceRowNumber || idx + 1);
      const sheetTag = isMultiSheetSelection ? String(rec?.source_sheet || '').trim() || undefined : undefined;
      const check = validateOpbRequiredFields(rec);
      if (check.errors.length > 0) {
        const missing: string[] = [];
        if (check.fieldErrors.borrower_name) missing.push('Borrower Name');
        invalid.push({ record: rec, rowNum, missing });
        return;
      }

      const duplicateMatch =
        existingRegisterIndex.findDuplicate(rec) || uploadIndex.findDuplicate(rec);
      if (duplicateMatch) {
        if (duplicateMatch.source === 'upload') {
          duplicates.push({
            record: rec,
            rowNum,
            match: duplicateMatch,
            shortLabel: duplicateMatch.shortLabel,
            reason: duplicateMatch.reason,
          });
          return;
        }

        const existingRec = duplicateMatch.matchedRecord;
        const existingId = String(existingRec?.id || '').trim();
        if (existingId && handledRegisterIds.has(existingId)) {
          duplicates.push({
            record: rec,
            rowNum,
            match: duplicateMatch,
            shortLabel: 'Duplicate in file (already matched)',
            reason: `Another row in this spreadsheet already matched ${existingRec?.borrower_name || rec.borrower_name}.`,
          });
          return;
        }

        const mergeRes = mergeMissingMortgageFields(existingRec, rec, { bank: 'opb' });
        if (mergeRes.hasUpdates) {
          if (existingId) handledRegisterIds.add(existingId);
          updates.push({
            record: rec,
            rowNum,
            existingId,
            filledFieldLabels: mergeRes.filledFieldLabels,
            match: duplicateMatch,
          });
          actionable.push(rec);
          uploadIndex.add(mergeRes.mergedRecord, {
            source: 'upload',
            rowNumber: rowNum,
            sheetName: sheetTag,
          });
          return;
        }

        if (existingId) handledRegisterIds.add(existingId);
        duplicates.push({
          record: rec,
          rowNum,
          match: duplicateMatch,
          shortLabel: 'Already up to date (skipped)',
          reason: `${duplicateMatch.reason} No missing fields to fill.`,
        });
        return;
      }

      fresh.push(rec);
      actionable.push(rec);
      uploadIndex.add(rec, { source: 'upload', rowNumber: rowNum, sheetName: sheetTag });
    });

    return {
      newRecords: fresh,
      updateRecords: updates,
      invalidRecords: invalid,
      duplicateRecords: duplicates,
      actionableRecords: actionable,
    };
  }, [
    parsedRecords,
    existingRegisterIndex,
    liveRecordsReady,
    loadingExistingRecords,
    parseVersion,
    sheetSelection,
    sheets.length,
  ]);

  const duplicateBreakdown = useMemo(() => {
    let inRegister = 0;
    let inFile = 0;
    duplicateRecords.forEach((item) => {
      if (item.match.source === 'register' && !item.shortLabel.toLowerCase().includes('in file')) {
        inRegister += 1;
      } else {
        inFile += 1;
      }
    });
    return { inRegister, inFile };
  }, [duplicateRecords]);

  const previewRows = useMemo(() => {
    const invalidPreview = invalidRecords.slice(0, 2).map((item) => ({
      rec: item.record,
      rowNum: item.rowNum,
      missing: item.missing,
      updateFilledLabels: null as string[] | null,
      duplicateInfo: null as { shortLabel: string; reason: string } | null,
    }));
    const updatePreview = updateRecords.slice(0, 3).map((item) => ({
      rec: item.record,
      rowNum: item.rowNum,
      missing: [] as string[],
      updateFilledLabels: item.filledFieldLabels as string[] | null,
      duplicateInfo: null as { shortLabel: string; reason: string } | null,
    }));
    const duplicatePreview = duplicateRecords.slice(0, 2).map((item) => ({
      rec: item.record,
      rowNum: item.rowNum,
      missing: [] as string[],
      updateFilledLabels: null as string[] | null,
      duplicateInfo: { shortLabel: item.shortLabel, reason: item.reason } as {
        shortLabel: string;
        reason: string;
      } | null,
    }));
    const remainingSlots = Math.max(
      0,
      8 - invalidPreview.length - updatePreview.length - duplicatePreview.length
    );
    const newPreview = newRecords.slice(0, remainingSlots).map((rec, idx) => ({
      rec,
      rowNum: Number(rec?._sourceRowNumber || idx + 1),
      missing: [] as string[],
      updateFilledLabels: null as string[] | null,
      duplicateInfo: null as { shortLabel: string; reason: string } | null,
    }));
    return [...invalidPreview, ...updatePreview, ...duplicatePreview, ...newPreview];
  }, [newRecords, updateRecords, invalidRecords, duplicateRecords]);

  const handleFileLoad = useCallback(
    async (file: File) => {
      const loadSeq = ++fileLoadSeqRef.current;
      setErrorMsg(null);
      setSuccessMsg(null);
      setProgressMsg(null);
      setSheets([]);
      setSheetSelection('ALL');
      setFileName(file.name);

      try {
        const [buffer] = await Promise.all([file.arrayBuffer(), loadLiveExistingRecords()]);
        if (!isMountedRef.current || loadSeq !== fileLoadSeqRef.current) return;

        const isCsv = file.name.toLowerCase().endsWith('.csv');
        const workbook = XLSX.read(buffer, { type: 'array', cellDates: false, raw: isCsv });
        const extractedSheets: OpbSheetData[] = (workbook.SheetNames || []).map((name) => {
          const ws = workbook.Sheets[name];
          const extracted = ws
            ? extractExactSheetRows(ws)
            : { rows: [], startRowNumber: 1 };
          return {
            sheetName: name,
            rows: extracted.rows,
            startRowNumber: extracted.startRowNumber,
          };
        });

        if (extractedSheets.length === 0) {
          throw new Error('The selected workbook does not contain any readable sheets.');
        }

        if (!isMountedRef.current || loadSeq !== fileLoadSeqRef.current) return;
        setSheets(extractedSheets);
        setParseVersion((v) => v + 1);

        if (extractedSheets.length === 1) {
          setSheetSelection(extractedSheets[0].sheetName);
        } else {
          setSheetSelection('ALL');
        }
      } catch (err: any) {
        if (!isMountedRef.current || loadSeq !== fileLoadSeqRef.current) return;
        setSheets([]);
        setParseVersion((v) => v + 1);
        setErrorMsg(
          err?.message ||
            'Could not read spreadsheet. Please upload a valid .xlsx, .xls, or .csv file.'
        );
      }
    },
    [loadLiveExistingRecords]
  );

  useEffect(() => {
    if (initialFile && loadedInitialFileRef.current !== initialFile) {
      loadedInitialFileRef.current = initialFile;
      handleFileLoad(initialFile);
    }
  }, [initialFile, handleFileLoad]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      handleFileLoad(file);
    }
    e.target.value = '';
  };

  const handleDrop = (e: React.DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      handleFileLoad(file);
    }
  };

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    if (!canImportMortgages) {
      setErrorMsg(
        'Access Denied: Only Super Admin or Esther Jean is authorized to import Opportunity Bank records.'
      );
      return;
    }

    if (sheets.length === 0) {
      setErrorMsg('Please select an Excel or CSV file (.xlsx, .xls, or .csv) first.');
      return;
    }

    if (parsedRecords.length === 0) {
      setErrorMsg('No Opportunity Bank mortgage rows were detected in the selected sheet.');
      return;
    }

    if (loadingExistingRecords || !liveRecordsReady) {
      setErrorMsg('Still syncing live Opportunity Bank records from the database. Please wait a moment and try again.');
      return;
    }

    if (actionableRecords.length === 0) {
      if (duplicateRecords.length > 0 && invalidRecords.length === 0) {
        setErrorMsg(
          `No changes needed: all ${duplicateRecords.length} detected row(s) already exist in Opportunity Bank with no missing fields to fill (or are duplicates within the file).`
        );
      } else if (duplicateRecords.length > 0 && invalidRecords.length > 0) {
        setErrorMsg(
          `Cannot import: ${duplicateRecords.length} row(s) are unchanged/duplicates and ${invalidRecords.length} row(s) are missing a required Borrower Name.`
        );
      } else {
        setErrorMsg(
          `Cannot import: all ${invalidRecords.length} detected row(s) are missing a required Borrower Name. Please update that column and re-upload.`
        );
      }
      return;
    }

    setImporting(true);
    setProgressMsg(
      updateRecords.length > 0 && newRecords.length > 0
        ? `Adding ${newRecords.length} new record(s) and filling missing fields on ${updateRecords.length} existing Opportunity Bank record(s)...`
        : updateRecords.length > 0
          ? `Filling missing fields on ${updateRecords.length} existing Opportunity Bank record(s)...`
          : `Importing ${newRecords.length} new Opportunity Bank record(s) into ${OPB_MORTGAGES_COLLECTION}...`
    );

    try {
      const result = await OpbMortgageService.importOpbMortgages(
        actionableRecords,
        (msg) => setProgressMsg(msg),
        currentUser,
        userPermissions
      );
      const totalSkippedDupes = duplicateRecords.length + Number(result.skippedDuplicateCount || 0);
      const skippedDupesNote =
        totalSkippedDupes > 0 ? ` (${totalSkippedDupes} unchanged/duplicate row(s) skipped)` : '';
      const insertedNum = Number(result.insertedCount ?? 0);
      const updatedNum = Number(result.updatedCount ?? 0);
      const actionSummary =
        insertedNum > 0 && updatedNum > 0
          ? `added ${insertedNum} new and updated missing fields on ${updatedNum} existing Opportunity Bank record(s)`
          : updatedNum > 0
            ? `filled missing fields on ${updatedNum} existing Opportunity Bank record(s)`
            : `imported ${result.count} new Opportunity Bank record(s)`;

      if (result.success && result.cloudSaved && !result.failedCount) {
        setSuccessMsg(
          `Successfully ${actionSummary} in ${OPB_MORTGAGES_COLLECTION}${skippedDupesNote}.`
        );
        setTimeout(() => {
          onSuccess({
            count: result.count,
            cloudSaved: true,
            cloudSavedCount: result.cloudSavedCount ?? result.count,
            failedCount: 0,
          });
          onClose();
        }, 900);
      } else if (result.success && result.count > 0) {
        const failedSample = (result.failedRows || [])
          .slice(0, 3)
          .map((f) => `Row ${f.rowIndex} (${f.clientName}): ${f.error}`)
          .join(' • ');
        const warningText =
          result.failedCount && result.failedCount > 0
            ? `Saved ${result.count} of ${result.totalAttempted || actionableRecords.length} record(s), with ${result.failedCount} sync issue(s).${failedSample ? ` ${failedSample}` : ''}`
            : result.cloudError || 'Records saved to the firm register; central sync notice reported.';
        setSuccessMsg(`Successfully ${actionSummary}${skippedDupesNote}.`);
        setErrorMsg(warningText);
        onSuccess({
          count: result.count,
          cloudSaved: false,
          cloudSavedCount: result.cloudSavedCount ?? result.count,
          failedCount: result.failedCount,
          cloudError: warningText,
        });
      } else {
        const failedSample = (result.failedRows || [])
          .slice(0, 3)
          .map((f) => `Row ${f.rowIndex} (${f.clientName}): ${f.error}`)
          .join(' • ');
        setErrorMsg(
          failedSample
            ? `${result.error || 'Import failed.'} (${failedSample})`
            : result.error || 'Import failed. Please check the file columns and try again.'
        );
      }
    } catch (err: any) {
      console.error('[OpbImportExcelModal] Import error:', err);
      setErrorMsg(err?.message || 'Unexpected error occurred during Opportunity Bank import.');
    } finally {
      setImporting(false);
      setProgressMsg(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
      <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200/80 dark:border-slate-800 w-full max-w-4xl max-h-[94vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="bg-gradient-to-r from-emerald-900 via-teal-900 to-slate-900 px-6 py-4 text-white flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center text-emerald-300">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white tracking-wide">
                Import Opportunity Bank (OPB) Excel Register
              </h2>
              <p className="text-[11px] text-emerald-200/90 mt-0.5">
                Upload .xlsx, .xls, or .csv rows directly into the independent {OPB_MORTGAGES_COLLECTION} register
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={importing}
            className="text-slate-300 hover:text-white p-1.5 rounded-lg hover:bg-white/10 transition"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        {!canImportMortgages ? (
          <div className="p-8 text-center space-y-4">
            <div className="w-12 h-12 mx-auto rounded-full bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 flex items-center justify-center text-rose-600 dark:text-rose-400">
              <Lock className="w-5 h-5" />
            </div>
            <div className="space-y-1">
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Access Restricted</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                Bulk Excel imports for Opportunity Bank (OPB) are strictly restricted to{' '}
                <strong className="text-slate-700 dark:text-slate-200">Esther Jean</strong>.
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-semibold transition"
            >
              Close Window
            </button>
          </div>
        ) : (
          <form onSubmit={handleImport} className="p-6 space-y-5 overflow-y-auto flex-1 text-xs">
            {errorMsg && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 flex items-center gap-2.5 text-rose-800 dark:text-rose-300">
                <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}
            {progressMsg && (
              <div className="p-3 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/60 flex items-center justify-between text-blue-800 dark:text-blue-300">
                <span>{progressMsg}</span>
                <Loader2 className="w-4 h-4 animate-spin shrink-0 text-blue-600 dark:text-blue-400" />
              </div>
            )}
            {successMsg && (
              <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 flex items-center gap-2.5 text-emerald-800 dark:text-emerald-300">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span className="font-medium">{successMsg}</span>
              </div>
            )}

            {/* 1. Target OPB Destination */}
            <div className="bg-slate-50 dark:bg-slate-800/50 p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 space-y-3">
              <div className="flex items-center gap-1.5 text-slate-800 dark:text-slate-100 font-bold uppercase tracking-wider text-[11px]">
                <Building2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>1. Target OPB Collection</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Lending Bank
                  </label>
                  <input
                    type="text"
                    value="Opportunity Bank (OPB)"
                    readOnly
                    disabled
                    className="w-full bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-700 dark:text-slate-300 font-semibold cursor-not-allowed"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    MK Firm Branch <span className="text-rose-500">*</span>
                  </label>
                  <select
                    value={firmBranchStation}
                    onChange={(e) => setFirmBranchStation(e.target.value)}
                    disabled={importing || !canSelectAnyBranch}
                    className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 font-semibold focus:ring-2 focus:ring-emerald-500 focus:outline-none disabled:opacity-60"
                  >
                    {firmBranchOptions.map((b) => (
                      <option key={b.id} value={b.name}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Reporting Period
                  </label>
                  <div className="w-full bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-600 dark:text-slate-300 font-medium">
                    Auto-derived from Date of Instruction
                  </div>
                </div>
              </div>
            </div>

            {/* 2. File Picker / Dropzone */}
            <div className="space-y-2.5">
              <div className="flex items-center gap-1.5 text-slate-800 dark:text-slate-100 font-bold uppercase tracking-wider text-[11px]">
                <Calendar className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>2. Select OPB Spreadsheet (.xlsx, .xls, .csv)</span>
              </div>

              <label
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={handleDrop}
                className={`flex flex-col items-center justify-center border-2 border-dashed rounded-2xl p-6 cursor-pointer transition ${
                  isDragging
                    ? 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/30'
                    : 'border-slate-300 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/40 hover:border-emerald-400 hover:bg-emerald-50/30 dark:hover:bg-emerald-950/20'
                }`}
              >
                <Upload className="w-7 h-7 text-emerald-600 dark:text-emerald-400 mb-2" />
                <span className="font-semibold text-slate-800 dark:text-slate-100 text-sm">
                  {fileName || 'Click to choose or drag & drop an OPB .xlsx, .xls, or .csv file'}
                </span>
                <span className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 text-center">
                  Maps Date of Instruction, PRN, Borrower Name *, Bank Branch, Property Description, Loan Amount, Type of mortgage, Total Disbursements (with or without itemized breakdown), Legal Fees, 18% VAT, Grand Total, Amount Paid, Status of Payment, PRN Status, Dates &amp; Comments / Remarks
                </span>
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  onChange={handleFileChange}
                  disabled={importing}
                  className="hidden"
                />
              </label>
            </div>

            {/* 3. Sheet Selector & Live Preview */}
            {sheets.length > 0 && (
              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-5 space-y-3 shadow-2xs">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <span className="font-bold text-slate-800 dark:text-slate-100 block tabular-nums">
                      {loadingExistingRecords || !liveRecordsReady
                        ? `OPB Preview (${parsedRecords.length} rows — checking live ${OPB_MORTGAGES_COLLECTION} records...)`
                        : `OPB Preview (${newRecords.length} new${
                            updateRecords.length > 0
                              ? `, ${updateRecords.length} fill missing fields`
                              : ''
                          }${
                            duplicateRecords.length > 0
                              ? `, ${duplicateRecords.length} unchanged/duplicate skipped`
                              : ''
                          }${
                            invalidRecords.length > 0 ? `, ${invalidRecords.length} incomplete` : ''
                          } of ${parsedRecords.length} rows)`}
                    </span>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      Collection:{' '}
                      <strong className="font-mono text-emerald-700 dark:text-emerald-400">
                        {OPB_MORTGAGES_COLLECTION}
                      </strong>{' '}
                      · <strong className="text-blue-700 dark:text-blue-400">Period derived per row from Date of Instruction</strong>
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={splitSlashPrns}
                        onChange={(e) => setSplitSlashPrns(e.target.checked)}
                        disabled={importing}
                        className="rounded border-slate-300 dark:border-slate-600 text-emerald-600 focus:ring-emerald-500"
                      />
                      <span>Split &quot;/&quot; PRNs into separate records</span>
                    </label>

                    {sheets.length > 1 && (
                      <div className="flex items-center gap-2">
                        <label className="font-semibold text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          Excel Sheet:
                        </label>
                        <select
                          value={sheetSelection}
                          onChange={(e) => setSheetSelection(e.target.value)}
                          disabled={importing}
                          className="bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                        >
                          <option value="ALL">All Sheets ({sheets.length})</option>
                          {sheets.map((s) => (
                            <option key={s.sheetName} value={s.sheetName}>
                              {s.sheetName}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                </div>

                {splitSlashPrns && splitPrnSummary.sourceRowsWithSlash > 0 && (
                  <div className="px-3 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 text-emerald-900 dark:text-emerald-200 text-[11px] flex items-center gap-2 tabular-nums">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <span>
                      Separated {splitPrnSummary.sourceRowsWithSlash} slash-delimited PRN row(s) into{' '}
                      <strong>{splitPrnSummary.totalExpandedRecords}</strong> individual PRN records with exact string formatting.
                    </span>
                  </div>
                )}

                {updateRecords.length > 0 && (
                  <div className="p-3 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/60 text-blue-900 dark:text-blue-200 text-xs flex items-start gap-2.5">
                    <CheckCircle2 className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                    <div className="space-y-0.5">
                      <div className="font-semibold">
                        {updateRecords.length} matching existing record(s) will have missing fields filled only — existing values are preserved and no records are deleted or overwritten with blanks.
                      </div>
                      <div className="text-[11px] opacity-90">
                        Updates (e.g.{' '}
                        {updateRecords
                          .slice(0, 3)
                          .map((item) => `Row ${item.rowNum}: fills ${item.filledFieldLabels.slice(0, 3).join(', ')}${item.filledFieldLabels.length > 3 ? ` +${item.filledFieldLabels.length - 3}` : ''}`)
                          .join('; ')}
                        {updateRecords.length > 3 ? ` + ${updateRecords.length - 3} more` : ''}) are highlighted in blue below.
                      </div>
                    </div>
                  </div>
                )}

                {duplicateRecords.length > 0 && (
                  <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200 text-xs flex items-start gap-2.5">
                    <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    <div className="space-y-0.5">
                      <div className="font-semibold">
                        {duplicateRecords.length} unchanged or duplicate row(s) will be skipped automatically
                        {duplicateBreakdown.inRegister > 0 && duplicateBreakdown.inFile > 0
                          ? ` (${duplicateBreakdown.inRegister} already up to date in register, ${duplicateBreakdown.inFile} duplicated within file)`
                          : duplicateBreakdown.inRegister > 0
                            ? ` (already exist in ${OPB_MORTGAGES_COLLECTION} with no missing fields to fill)`
                            : ' (duplicated within this spreadsheet)'}
                        .
                      </div>
                      <div className="text-[11px] opacity-90">
                        Skipped rows (e.g.{' '}
                        {duplicateRecords
                          .slice(0, 3)
                          .map((item) => `Row ${item.rowNum}: ${item.shortLabel}`)
                          .join('; ')}
                        {duplicateRecords.length > 3 ? ` + ${duplicateRecords.length - 3} more` : ''}) are highlighted in amber below. Existing records remain intact.
                      </div>
                    </div>
                  </div>
                )}

                {invalidRecords.length > 0 && (
                  <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 text-rose-800 dark:text-rose-300 text-xs flex items-start gap-2.5">
                    <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                    <div className="space-y-0.5">
                      <div className="font-semibold">
                        {invalidRecords.length} row(s) are missing required Borrower Name.
                      </div>
                      <div className="text-[11px] opacity-90">
                        Skipped rows (e.g. Row{' '}
                        {invalidRecords
                          .slice(0, 4)
                          .map((item) => `${item.rowNum} [${item.missing.join(', ')}]`)
                          .join('; ')}
                        {invalidRecords.length > 4 ? ` + ${invalidRecords.length - 4} more` : ''}) are highlighted below.
                      </div>
                    </div>
                  </div>
                )}

                {(loadingExistingRecords || !liveRecordsReady) && parsedRecords.length > 0 && (
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs flex items-center gap-2.5">
                    <Loader2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 animate-spin shrink-0" />
                    <span>
                      Checking live records in <strong className="font-mono">{OPB_MORTGAGES_COLLECTION}</strong> before classifying new, matching, and duplicate rows...
                    </span>
                  </div>
                )}

                {parsedRecords.length > 0 && liveRecordsReady && !loadingExistingRecords ? (
                  <div className="w-full max-w-full overflow-x-auto overscroll-x-contain border border-slate-200/80 dark:border-slate-800 rounded-2xl">
                    <table className="w-full min-w-max text-left text-[11px] border-collapse">
                      <thead className="bg-slate-50/90 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 border-b border-slate-200/80 dark:border-slate-800">
                        <tr className="divide-x divide-slate-200/60 dark:divide-slate-800">
                          <th className="py-2.5 px-3 font-semibold text-right align-top tabular-nums whitespace-nowrap">Row</th>
                          <th className="py-2.5 px-3.5 font-semibold text-left align-top whitespace-normal min-w-[110px]">Date of Instruction</th>
                          <th className="py-2.5 px-3.5 font-semibold text-left align-top whitespace-normal min-w-[110px]">Period (Auto)</th>
                          <th className="py-2.5 px-3.5 font-semibold text-left align-top whitespace-normal min-w-[160px]">Client / Borrower Name *</th>
                          <th className="py-2.5 px-3.5 font-semibold text-left align-top whitespace-normal min-w-[135px]">PRN</th>
                          <th className="py-2.5 px-3.5 font-semibold text-left align-top whitespace-normal min-w-[130px]">Bank Branch</th>
                          <th className="py-2.5 px-3.5 font-semibold text-left align-top whitespace-normal min-w-[130px]">MK Firm Branch</th>
                          <th className="py-2.5 px-3.5 font-semibold text-left align-top whitespace-normal min-w-[180px]">Property Description</th>
                          <th className="py-2.5 px-3.5 font-semibold text-right align-top tabular-nums whitespace-nowrap">Loan Amount</th>
                          <th className="py-2.5 px-3.5 font-semibold text-left align-top whitespace-normal min-w-[145px]">Type of mortgage</th>
                          <th className="py-2.5 px-3.5 font-semibold text-right align-top tabular-nums whitespace-nowrap">Total Disbursements</th>
                          <th className="py-2.5 px-3.5 font-semibold text-right align-top tabular-nums whitespace-nowrap">Legal Fees</th>
                          <th className="py-2.5 px-3.5 font-semibold text-right align-top tabular-nums whitespace-nowrap">VAT 18%</th>
                          <th className="py-2.5 px-3.5 font-semibold text-right align-top tabular-nums whitespace-nowrap">Grand Total</th>
                          <th className="py-2.5 px-3.5 font-bold text-right align-top tabular-nums whitespace-nowrap text-emerald-800 dark:text-emerald-300">Amount Paid</th>
                          <th className="py-2.5 px-3.5 font-semibold text-left align-top whitespace-normal min-w-[125px]">Status of Payment</th>
                          <th className="py-2.5 px-3.5 font-semibold text-left align-top whitespace-normal min-w-[125px]">PRN Status</th>
                          <th className="py-2.5 px-3.5 font-semibold text-left align-top whitespace-normal min-w-[160px]">Comments / Remarks</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-slate-700 dark:text-slate-300">
                        {previewRows.map(({ rec, rowNum, missing, updateFilledLabels, duplicateInfo }, i) => {
                          const isInvalidRow = missing.length > 0;
                          const isUpdateRow = Boolean(updateFilledLabels && updateFilledLabels.length > 0);
                          const isDuplicateRow = Boolean(duplicateInfo);
                          const missingName = !String(rec.borrower_name || '').trim();
                          const prnParts = splitOpbPrns(rec.prn);
                          const missingPrn = prnParts.length === 0;
                          const rawInstr = String(rec.date_of_instruction || '').trim();
                          const formattedInstr = /^\d{4}-\d{2}-\d{2}/.test(rawInstr)
                            ? rawInstr.slice(0, 10)
                            : rawInstr;
                          return (
                            <tr
                              key={`${rowNum}-${rec._splitPart || 1}-${i}`}
                              className={`divide-x divide-slate-100/70 dark:divide-slate-800/70 ${
                                isInvalidRow
                                  ? 'bg-rose-50/70 dark:bg-rose-950/30'
                                  : isUpdateRow
                                    ? 'bg-blue-50/70 dark:bg-blue-950/30'
                                    : isDuplicateRow
                                      ? 'bg-amber-50/70 dark:bg-amber-950/30'
                                      : 'hover:bg-slate-50/80 dark:hover:bg-slate-800/50'
                              }`}
                            >
                              <td className="py-2.5 px-3 text-right align-top font-mono tabular-nums text-slate-500 whitespace-nowrap">
                                {rowNum}
                                {(rec._splitTotal || 1) > 1 && (
                                  <span className="block text-[10px] text-emerald-700 dark:text-emerald-400">
                                    ({rec._splitPart}/{rec._splitTotal})
                                  </span>
                                )}
                              </td>
                              <td className="py-2.5 px-3.5 text-left align-top font-mono tabular-nums whitespace-normal break-words max-w-[130px]">
                                {formattedInstr || '-'}
                              </td>
                              <td className="py-2.5 px-3.5 text-left align-top font-mono tabular-nums text-blue-700 dark:text-blue-300 whitespace-nowrap">
                                {[rec.month_sheet, rec.record_year].filter(Boolean).join(' ') || '-'}
                              </td>
                              <td
                                className={`py-2.5 px-3.5 text-left align-top font-semibold whitespace-normal break-words max-w-[220px] ${
                                  missingName
                                    ? 'text-rose-700 dark:text-rose-300 bg-rose-100/80 dark:bg-rose-900/40'
                                    : isUpdateRow
                                      ? 'text-blue-900 dark:text-blue-200'
                                      : isDuplicateRow
                                        ? 'text-amber-900 dark:text-amber-200'
                                        : 'text-slate-900 dark:text-slate-100'
                                }`}
                              >
                                {missingName ? 'Missing Borrower Name' : rec.borrower_name}
                                {isUpdateRow && updateFilledLabels && (
                                  <span
                                    title={`Will fill missing fields only: ${updateFilledLabels.join(', ')}`}
                                    className="block mt-0.5 text-[10px] font-medium text-blue-700 dark:text-blue-300"
                                  >
                                    Fills missing: {updateFilledLabels.slice(0, 3).join(', ')}
                                    {updateFilledLabels.length > 3 ? ` +${updateFilledLabels.length - 3}` : ''}
                                  </span>
                                )}
                                {duplicateInfo && (
                                  <span
                                    title={duplicateInfo.reason}
                                    className="block mt-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300"
                                  >
                                    {duplicateInfo.shortLabel}
                                  </span>
                                )}
                              </td>
                              <td className="py-2.5 px-3.5 text-left align-top font-mono tabular-nums whitespace-normal break-words max-w-[180px]">
                                {missingPrn ? (
                                  '-'
                                ) : (
                                  <div className="flex flex-col items-start gap-0.5">
                                    {prnParts.map((part, pIdx) => (
                                      <span key={`${rowNum}-p-${pIdx}`} className="break-words leading-snug">
                                        {part}
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </td>
                              <td className="py-2.5 px-3.5 text-left align-top whitespace-normal break-words max-w-[160px]">
                                {rec.bank_branch_station || '-'}
                              </td>
                              <td className="py-2.5 px-3.5 text-left align-top text-slate-500 dark:text-slate-400 whitespace-normal break-words max-w-[160px]">
                                {rec.firm_branch_station || firmBranchStation}
                              </td>
                              <td className="py-2.5 px-3.5 text-left align-top text-slate-600 dark:text-slate-300 whitespace-normal break-words max-w-[240px]">
                                {rec.property_description || '-'}
                              </td>
                              <td className="py-2.5 px-3.5 font-mono tabular-nums text-right align-top whitespace-nowrap">
                                UGX {Number(rec.loan_amount || 0).toLocaleString()}
                              </td>
                              <td className="py-2.5 px-3.5 text-left align-top whitespace-normal break-words max-w-[170px]">
                                {rec.type_of_mortgage || '-'}
                              </td>
                              <td className="py-2.5 px-3.5 font-mono tabular-nums text-right align-top whitespace-nowrap">
                                UGX {Number(rec.total_disbursements || 0).toLocaleString()}
                              </td>
                              <td className="py-2.5 px-3.5 font-mono tabular-nums text-right align-top whitespace-nowrap">
                                UGX {Number(rec.legal_fees || 0).toLocaleString()}
                              </td>
                              <td className="py-2.5 px-3.5 font-mono tabular-nums text-right align-top whitespace-nowrap">
                                UGX {Number(rec.vat_18 || 0).toLocaleString()}
                              </td>
                              <td className="py-2.5 px-3.5 font-mono tabular-nums text-right align-top font-semibold text-blue-700 dark:text-blue-400 whitespace-nowrap">
                                UGX {Number(rec.grand_total || 0).toLocaleString()}
                              </td>
                              <td className="py-2.5 px-3.5 font-mono tabular-nums text-right align-top font-bold text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                                UGX {Number(rec.amount_paid || 0).toLocaleString()}
                              </td>
                              <td className="py-2.5 px-3.5 text-left align-top font-medium whitespace-normal break-words max-w-[140px]">
                                {rec.status_of_payment || 'Unpaid'}
                              </td>
                              <td className="py-2.5 px-3.5 text-left align-top font-semibold whitespace-normal break-words max-w-[135px]">
                                {(() => {
                                  const previewPrnStatus = resolveEffectivePrnStatus(
                                    rec.prn,
                                    rec.prn_status || rec.payment_status_prn
                                  );
                                  return (
                                    <span
                                      className={
                                        previewPrnStatus === 'Verified'
                                          ? 'text-emerald-700 dark:text-emerald-400'
                                          : 'text-amber-700 dark:text-amber-400'
                                      }
                                    >
                                      {previewPrnStatus}
                                    </span>
                                  );
                                })()}
                              </td>
                              <td className="py-2.5 px-3.5 text-left align-top text-slate-600 dark:text-slate-400 whitespace-normal break-words max-w-[220px]">
                                {rec.comments || '-'}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    {parsedRecords.length > previewRows.length && (
                      <div className="bg-slate-50 dark:bg-slate-800/60 px-3 py-1.5 text-[11px] text-slate-500 dark:text-slate-400 border-t border-slate-200/80 dark:border-slate-800 tabular-nums">
                        + {parsedRecords.length - previewRows.length} more rows detected ({newRecords.length} new
                        {updateRecords.length > 0 ? `, ${updateRecords.length} fill missing fields` : ''} ready to apply)
                      </div>
                    )}
                  </div>
                ) : parsedRecords.length === 0 ? (
                  <div className="p-3 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 rounded-xl text-amber-800 dark:text-amber-300 text-xs">
                    No Opportunity Bank mortgage rows were found in this sheet selection.
                  </div>
                ) : null}
              </div>
            )}

            {/* Footer */}
            <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200/80 dark:border-slate-800">
              <button
                type="button"
                onClick={onClose}
                disabled={importing}
                className="px-4 py-2 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg font-medium transition"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={
                  importing ||
                  loadingExistingRecords ||
                  !liveRecordsReady ||
                  actionableRecords.length === 0
                }
                className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-semibold shadow-xs disabled:opacity-50 transition flex items-center gap-1.5"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>
                  {importing
                    ? 'Syncing OPB Records...'
                    : (loadingExistingRecords || !liveRecordsReady) && sheets.length > 0
                      ? 'Checking Existing Records...'
                      : actionableRecords.length > 0
                        ? newRecords.length > 0 && updateRecords.length > 0
                          ? `Import ${newRecords.length} New & Fill ${updateRecords.length} Existing`
                          : updateRecords.length > 0
                            ? `Fill Missing Fields on ${updateRecords.length} Existing Record${updateRecords.length === 1 ? '' : 's'}`
                            : invalidRecords.length + duplicateRecords.length > 0
                              ? `Import ${newRecords.length} New OPB Records (${invalidRecords.length + duplicateRecords.length} Skipped)`
                              : `Import ${newRecords.length} New OPB Records`
                        : 'Import Excel Data'}
                </span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};

export default OpbImportExcelModal;
