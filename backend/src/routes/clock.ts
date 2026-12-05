import { Router } from 'express';
import { clockIn, clockOut, reportFrustrated, getClockStatus, listClockRecords, listActiveClockRecords, updateClockRecord, deleteClockRecord, createClockRecord, createOwnClockRecord, setClockTimes, myCalls, dueMeds, shiftMeds } from '../controllers/clockController';
import { authenticate, requireRole } from '../middleware/auth';
import { requirePermission } from '../middleware/permissions';

const router = Router();

router.use(authenticate);

router.get('/my-calls', myCalls);
router.get('/due-meds', dueMeds);
router.get('/shift-meds/:shiftId', shiftMeds);
router.post('/in', clockIn);
router.post('/out', clockOut);
// Carer-facing: report a visit as frustrated (no access / refused) at the door.
router.post('/frustrated', reportFrustrated);
router.get('/status', getClockStatus);
router.get('/active', requirePermission('manage_schedule'), listActiveClockRecords);
router.get('/records', listClockRecords);
// Office backfill of a missed visit's clock in/out (carer had no signal).
router.post('/records', requirePermission('manage_schedule'), createClockRecord);
// Carer self-records a PAST visit they forgot to clock in/out for (own visits,
// within a 7-day window). Audited as recorded-late.
router.post('/records/self', createOwnClockRecord);
// Carer corrects the actual start/end time on their own record (forgot to
// clock in/out). /start kept for the previously-deployed app build.
router.post('/records/:id/times', setClockTimes);
router.post('/records/:id/start', setClockTimes);
router.put('/records/:id', requirePermission('manage_schedule'), updateClockRecord);
// Remove an erroneous/duplicate clock record (e.g. a stranded double clock-in).
router.delete('/records/:id', requirePermission('manage_schedule'), deleteClockRecord);

export default router;
