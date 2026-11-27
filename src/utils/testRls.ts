import { pb, formatPocketBaseError } from '../lib/pocketbase';

export interface TestRlsResult {
  blocked: boolean;
  message: string;
  data?: any;
  error?: any;
}

/**
 * Diagnostic test for PocketBase Collection API Rules and branch isolation.
 * Attempts to insert a case record assigned to a foreign/unauthorized branch ('wrong-branch-id-123').
 */
export async function testUnauthorizedInsert(): Promise<TestRlsResult> {
  try {
    const created = await pb.collection('cases').create({
      title: 'Test Case',
      branch_id: 'wrong-branch-id-123',
    });

    if (created?.id) {
      try {
        await pb.collection('cases').delete(created.id);
      } catch {}
    }

    return {
      blocked: false,
      message: 'WARNING: The insert went through. Check your PocketBase Create Rule on the cases collection.',
      data: created,
    };
  } catch (err: any) {
    const msg = formatPocketBaseError(err, 'Unauthorized');
    return {
      blocked: true,
      message: `SUCCESS! PocketBase Access Rules correctly blocked the unauthorized insert: ${msg}`,
      error: err,
    };
  }
}

if (typeof window !== 'undefined') {
  (window as any).testUnauthorizedInsert = testUnauthorizedInsert;
}

export default testUnauthorizedInsert;
