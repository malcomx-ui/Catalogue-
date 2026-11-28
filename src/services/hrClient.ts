export {
  hrSupabase,
  isSuperAdminUser,
  isHrManagerUser,
  canAccessHrManagement,
  syncFirmUsersToHrModule,
  submitLeaveRequest,
  getStaffLeaveBalances,
  fetchStaffLeaveBalances,
  fetchEmployeeLeaveBalance,
} from '../lib/hrSupabase';
export type {
  ActiveUser,
  HrSyncedEmployee,
  SyncFirmUsersResult,
  HrLeaveRequestRecord,
  SubmitLeaveRequestInput,
  SubmitLeaveRequestResult,
  StaffLeaveBalance,
  FetchStaffLeaveBalancesOptions,
  FetchStaffLeaveBalancesResult,
} from '../lib/hrSupabase';
