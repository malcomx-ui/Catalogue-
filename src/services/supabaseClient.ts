import { pb } from '../lib/pocketbase';

export { pb };
export const supabase = pb as any;
export default pb;
