# eRequisition Backup

Snapshot created before refining the MK eRequisition form.

## Backed-up files
- `CashRequisitionModule.tsx.bak` -> `/src/components/CashRequisitionModule.tsx`
- `cashRequisitionStore.ts.bak` -> `/src/lib/cashRequisitionStore.ts`
- `StaffDashboard.tsx.bak` -> `/src/components/StaffDashboard.tsx`
- `App.tsx.bak` -> `/src/App.tsx`

## Restore command
```bash
cp backups/erequisition/CashRequisitionModule.tsx.bak src/components/CashRequisitionModule.tsx
cp backups/erequisition/cashRequisitionStore.ts.bak src/lib/cashRequisitionStore.ts
cp backups/erequisition/StaffDashboard.tsx.bak src/components/StaffDashboard.tsx
cp backups/erequisition/App.tsx.bak src/App.tsx
```
