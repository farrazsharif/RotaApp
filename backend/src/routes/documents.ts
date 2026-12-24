import { Router, Request, Response, NextFunction, RequestHandler } from 'express';
import multer from 'multer';
import { authenticate, AuthRequest } from '../middleware/auth';
import { runWithCompany } from '../lib/tenantContext';
import { documentConfig, listDocuments, uploadDocument, updateDocument, downloadDocument, deleteDocument, listSharedDocuments, downloadSharedDocument } from '../controllers/documentController';

// Runs a handler inside the caller's company (tenant) scope and forwards any
// async rejection to the error handler. Re-establishing the scope matters for
// the upload route: multer parses the body on a stream event that runs outside
// the async-local tenant context set at auth, which would otherwise leave the
// document write unscoped (and Express 4 wouldn't surface the thrown error).
const scoped = (fn: RequestHandler): RequestHandler => (req, res, next) => {
  const companyId = (req as AuthRequest).user?.companyId;
  const run = () => Promise.resolve(fn(req, res, next)).catch(next);
  return companyId ? runWithCompany(companyId, run) : run();
};

// Files are held in memory just long enough to stream to R2. 20MB covers
// scanned certificates and multi-page PDFs.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

// Wrap multer so a too-large file returns a clean 400 instead of a 500.
function uploadSingle(req: Request, res: Response, next: NextFunction) {
  upload.single('file')(req, res, (err: unknown) => {
    if (err) {
      const code = (err as { code?: string }).code;
      const msg = code === 'LIMIT_FILE_SIZE' ? 'File is too large (max 20MB)' : 'Upload failed';
      return res.status(400).json({ error: msg });
    }
    next();
  });
}

const router = Router();

router.use(authenticate);

router.get('/config', documentConfig);
router.get('/', scoped(listDocuments));
router.post('/', uploadSingle, scoped(uploadDocument));
router.patch('/:id', scoped(updateDocument));
router.get('/:id/download', scoped(downloadDocument));
router.delete('/:id', scoped(deleteDocument));

export default router;

// A SECOND router, mounted at /api/shared-documents, carrying only the two
// read handlers a carer is allowed to reach. Separate from the router above on
// purpose rather than as a tidy-up: everything on that one is gated on the
// capability that governs the owner, and letting carers through it to reach a
// client's shared file would open every colleague's DBS certificate in the same
// move. The handlers decide from the stored document row, so this router needs
// nothing beyond knowing who is asking.
export const sharedRouter = Router();

sharedRouter.use(authenticate);

sharedRouter.get('/', scoped(listSharedDocuments));
sharedRouter.get('/:id/download', scoped(downloadSharedDocument));
