export type BankFormFieldType =
  | 'text'
  | 'number'
  | 'date'
  | 'select'
  | 'textarea'
  | 'checkbox';

export interface BankFormFieldOption {
  value: string;
  label: string;
}

export interface BankFormFieldDefinition {
  /** Unique field key stored on the record / bank_specific_data */
  name: string;
  /** Human-readable field label */
  label: string;
  /** Input control type */
  type: BankFormFieldType;
  /** Whether the field is required before saving */
  required?: boolean;
  /** Optional placeholder text */
  placeholder?: string;
  /** Select options (for type === 'select') */
  options?: BankFormFieldOption[];
  /** Grid column span (1 or 2) */
  colSpan?: 1 | 2;
  /** Optional canonical top-level mortgage property to mirror into */
  canonicalKey?: string;
}

export interface BankFormSectionDefinition {
  id: string;
  title: string;
  description?: string;
  fields: BankFormFieldDefinition[];
}

export interface BankFormSchema {
  bankKey: string;
  bankName: string;
  /**
   * Blank/empty sections array until bank-specific fields are defined.
   * No dummy or placeholder bank fields are included here.
   */
  sections: BankFormSectionDefinition[];
}

export function normalizeBankSchemaKey(bankName?: string | null): string {
  const clean = String(bankName || '').trim().toLowerCase();
  if (!clean) return 'unknown_bank';
  if (clean === 'centenary bank') return 'centenary_bank';
  if (clean === 'finance trust' || clean === 'finance trust bank') return 'finance_trust';
  if (clean === 'rushere sacco') return 'rushere_sacco';
  if (
    clean === 'opportunity bank' ||
    clean === 'opportunity' ||
    clean === 'opb' ||
    clean === 'opportunity bank (opb)' ||
    clean === 'opportunity bank uganda'
  ) {
    return 'opportunity_bank';
  }
  if (clean === 'i&m bank' || clean === 'i & m bank' || clean === 'im bank') return 'im_bank';
  if (clean === 'bank of baroda' || clean === 'baroda') return 'bank_of_baroda';
  if (clean === 'kcb' || clean === 'kcb bank' || clean === 'kcb bank uganda') return 'kcb';
  return clean.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'custom_bank';
}

/**
 * Per-bank mortgage form schema registry for every non-Centenary bank.
 * Centenary Bank uses its preserved dedicated 19-column form structure.
 * Every other bank intentionally starts with an empty `sections: []` structure
 * (no dummy fields or mock forms) ready for bank-specific definitions.
 */
export const BANK_FORM_SCHEMAS: Record<string, BankFormSchema> = {
  finance_trust: {
    bankKey: 'finance_trust',
    bankName: 'Finance Trust',
    sections: [],
  },
  rushere_sacco: {
    bankKey: 'rushere_sacco',
    bankName: 'Rushere SACCO',
    sections: [],
  },
  opportunity_bank: {
    bankKey: 'opportunity_bank',
    bankName: 'Opportunity Bank',
    sections: [
      {
        id: 'opb_instruction_details',
        title: 'Instruction, PRN & Facility Details',
        fields: [
          { name: 'date_of_instruction', label: 'Date of Instruction', type: 'date' },
          { name: 'prn', label: 'PRN', type: 'text', required: false },
          { name: 'borrower_name', label: 'Borrower Name', type: 'text', required: true },
          { name: 'bank_branch_station', label: 'Bank Branch Station', type: 'text' },
          { name: 'firm_branch_station', label: 'MK Firm Branch', type: 'text' },
          { name: 'loan_amount', label: 'Loan Amount (UGX)', type: 'number' },
          {
            name: 'type_of_mortgage',
            label: 'Type of mortgage',
            type: 'select',
            options: [
              { value: 'Fresh mortgage', label: 'Fresh mortgage' },
              { value: 'Further charge', label: 'Further charge' },
              { value: 'Third party mortgage', label: 'Third party mortgage' },
              { value: 'Mortgage & Release', label: 'Mortgage & Release' },
            ],
          },
          { name: 'property_description', label: 'Property Description', type: 'textarea', colSpan: 2 },
        ],
      },
      {
        id: 'opb_disbursements',
        title: 'Disbursements & Statutory Fees',
        fields: [
          { name: 'stamp_duty', label: 'Stamp Duty (UGX)', type: 'number' },
          { name: 'extra_copies', label: 'Extra Copies (UGX)', type: 'number' },
          { name: 'registration_fee', label: 'Registration Fee (UGX)', type: 'number' },
          { name: 'other_fees', label: 'Other Fees (UGX)', type: 'number' },
          { name: 'bank_charges', label: 'Bank Charges (UGX)', type: 'number' },
          { name: 'transport', label: 'Transport (UGX)', type: 'number' },
          { name: 'total_disbursements', label: 'Total Disbursements (UGX)', type: 'number' },
        ],
      },
      {
        id: 'opb_billing_payment',
        title: 'Legal Fees, Payment & Tracking',
        fields: [
          { name: 'legal_fees', label: 'Legal Fees (UGX)', type: 'number' },
          { name: 'vat_18', label: 'VAT 18% (UGX)', type: 'number' },
          { name: 'grand_total', label: 'Grand Total (UGX)', type: 'number' },
          { name: 'amount_paid', label: 'Amount Paid (UGX)', type: 'number' },
          {
            name: 'status_of_payment',
            label: 'Status of Payment',
            type: 'select',
            options: [
              { value: 'Paid', label: 'Paid' },
              { value: 'Unpaid', label: 'Unpaid' },
              { value: 'Partially Paid', label: 'Partially Paid' },
            ],
          },
          {
            name: 'prn_status',
            label: 'PRN Status',
            type: 'select',
            options: [
              { value: 'Verified', label: 'Verified' },
              { value: 'Unverified', label: 'Unverified' },
            ],
          },
          { name: 'date_of_payment', label: 'Date of Payment', type: 'date' },
          { name: 'date_of_return', label: 'Date of Return', type: 'date' },
          { name: 'comments', label: 'Comments / Remarks', type: 'textarea', colSpan: 2 },
        ],
      },
    ],
  },
  im_bank: {
    bankKey: 'im_bank',
    bankName: 'I&M Bank',
    sections: [],
  },
  bank_of_baroda: {
    bankKey: 'bank_of_baroda',
    bankName: 'Bank of Baroda',
    sections: [],
  },
  kcb: {
    bankKey: 'kcb',
    bankName: 'KCB',
    sections: [],
  },
};

export function getBankFormSchema(bankName?: string | null): BankFormSchema {
  const key = normalizeBankSchemaKey(bankName);
  const existing = BANK_FORM_SCHEMAS[key];
  if (existing) {
    return existing;
  }
  return {
    bankKey: key,
    bankName: String(bankName || '').trim() || 'Lending Partner',
    sections: [],
  };
}

export function hasBankFormFields(bankName?: string | null): boolean {
  const schema = getBankFormSchema(bankName);
  return schema.sections.some((section) => section.fields.length > 0);
}
