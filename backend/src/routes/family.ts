import { Router, RequestHandler } from 'express';
import {
  listMyServiceUsers, getServiceUser, getCarePlan, listCallLogs, listMedications, listAdministrations,
} from '../controllers/familyController';
import { listSharedDocuments, downloadSharedDocument } from '../controllers/documentController';
import { authenticate, requireRole } from '../middleware/auth';
import { Role } from '../constants';

const router = Router();

router.use(authenticate);
router.use(requireRole(Role.FAMILY_MEMBER, Role.ADMIN));

router.get('/service-users', listMyServiceUsers);
router.get('/service-users/:serviceUserId', getServiceUser);
router.get('/care-plans/:serviceUserId', getCarePlan);
router.get('/call-logs/:serviceUserId', listCallLogs);
router.get('/medications/:serviceUserId', listMedications);
router.get('/administrations/:serviceUserId', listAdministrations);

// Express 4 does not catch a rejected promise: an async handler that throws
// leaves the request hanging until it times out, which in the portal reads as a
// spinner that never stops. The routes above have the same hazard and are left
// alone here rather than widened into this change; these two are forwarded by
// hand because they await both the database and R2.
const forward = (fn: RequestHandler): RequestHandler => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

// The same two handlers the carer app reaches at /api/shared-documents. They
// live here as well because a family token is confined to /api/family, which is
// worth keeping; the handlers branch on role, so one implementation serves both
// audiences and there is only ever one access rule to get right.
router.get('/documents', forward(listSharedDocuments));
router.get('/documents/:id/download', forward(downloadSharedDocument));

export default router;
