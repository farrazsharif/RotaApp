// Safety net for environments where the deploy doesn't run `prisma db push`:
// make sure the newer columns exist. Uses ADD COLUMN IF NOT EXISTS so it's
// idempotent and a no-op once the columns are present.
export async function ensureServiceUserColumns(prisma: any): Promise<void> {
  const cols = ['preferredName', 'gender', 'ethnicOrigin', 'keySafe', 'keySafeNotes', 'medsSafeCode', 'packageId', 'grabSheet', 'title', 'emergencyContactEmail', 'nextOfKinEmail'];
  for (const col of cols) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "ServiceUser" ADD COLUMN IF NOT EXISTS "${col}" TEXT`);
  }
  // JSON array column — non-null with a default so existing rows stay valid.
  await prisma.$executeRawUnsafe(`ALTER TABLE "ServiceUser" ADD COLUMN IF NOT EXISTS "supportCategories" TEXT NOT NULL DEFAULT '[]'`);
  // Per-visit care tasks (JSON array of { name, description?, visit? }).
  await prisma.$executeRawUnsafe(`ALTER TABLE "ServiceUser" ADD COLUMN IF NOT EXISTS "careTasks" TEXT NOT NULL DEFAULT '[]'`);
  // Out of scope for the One Page Profile check (see schema.prisma).
  await prisma.$executeRawUnsafe(`ALTER TABLE "ServiceUser" ADD COLUMN IF NOT EXISTS "profileExempt" BOOLEAN NOT NULL DEFAULT false`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "ServiceUser" ADD COLUMN IF NOT EXISTS "profileExemptReason" TEXT`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "ServiceUser" ADD COLUMN IF NOT EXISTS "likesExempt" BOOLEAN NOT NULL DEFAULT false`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "ServiceUser" ADD COLUMN IF NOT EXISTS "likesExemptReason" TEXT`);
  // Flag marking an open-ended recurring series for the permanent top-up job.
  await prisma.$executeRawUnsafe(`ALTER TABLE "Shift" ADD COLUMN IF NOT EXISTS "seriesPermanent" BOOLEAN NOT NULL DEFAULT false`);
  // Does the carer administer medication on this visit? Off for personal-care-
  // only visits so their doses don't show to (and block) that carer.
  await prisma.$executeRawUnsafe(`ALTER TABLE "Shift" ADD COLUMN IF NOT EXISTS "givesMedication" BOOLEAN NOT NULL DEFAULT true`);
  // ECM: manager's reason/explanation for a short or missed visit.
  await prisma.$executeRawUnsafe(`ALTER TABLE "Shift" ADD COLUMN IF NOT EXISTS "ecmNote" TEXT`);
  // Cancellation billing — a cancelled visit can still be chargeable, with a
  // reason captured for reporting.
  await prisma.$executeRawUnsafe(`ALTER TABLE "Shift" ADD COLUMN IF NOT EXISTS "cancelBillable" BOOLEAN NOT NULL DEFAULT false`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "Shift" ADD COLUMN IF NOT EXISTS "cancelChargeType" TEXT`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "Shift" ADD COLUMN IF NOT EXISTS "cancelChargePercent" DOUBLE PRECISION`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "Shift" ADD COLUMN IF NOT EXISTS "cancelChargeAmount" DOUBLE PRECISION`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "Shift" ADD COLUMN IF NOT EXISTS "cancelReason" TEXT`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "Shift" ADD COLUMN IF NOT EXISTS "cancelledAt" TIMESTAMP(3)`);
  // Shared call-log signatures for double/triple-up calls (JSON array).
  await prisma.$executeRawUnsafe(`ALTER TABLE "CallLog" ADD COLUMN IF NOT EXISTS "signedBy" TEXT`);
  // Ticked checklist tasks the carer completed on the visit (JSON array); the
  // visit note is auto-written from these.
  await prisma.$executeRawUnsafe(`ALTER TABLE "CallLog" ADD COLUMN IF NOT EXISTS "tasks" TEXT NOT NULL DEFAULT '[]'`);
  // Supported-living per-visit session log: which support domains were helped with.
  await prisma.$executeRawUnsafe(`ALTER TABLE "CallLog" ADD COLUMN IF NOT EXISTS "supportDomains" TEXT NOT NULL DEFAULT '[]'`);
  // Company's configurable carer-app visit checklist (JSON array of task defs).
  await prisma.$executeRawUnsafe(`ALTER TABLE "OrgSettings" ADD COLUMN IF NOT EXISTS "callLogTasks" TEXT NOT NULL DEFAULT '[]'`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "OrgSettings" ADD COLUMN IF NOT EXISTS "callLogTasksEnabled" BOOLEAN NOT NULL DEFAULT true`);
  // Manual CQC self-assessment for the quality statements the app can't auto-check.
  await prisma.$executeRawUnsafe(`ALTER TABLE "OrgSettings" ADD COLUMN IF NOT EXISTS "cqcSelfAssessment" TEXT NOT NULL DEFAULT '{}'`);
  // Editable staff-file compliance checklist ('[]' = use built-in defaults).
  await prisma.$executeRawUnsafe(`ALTER TABLE "OrgSettings" ADD COLUMN IF NOT EXISTS "staffFileRequirements" TEXT NOT NULL DEFAULT '[]'`);
  // Held-on-paper metadata for the Likes & Dislikes form (JSON, nullable).
  await prisma.$executeRawUnsafe(`ALTER TABLE "LikesDislikes" ADD COLUMN IF NOT EXISTS "paperMeta" TEXT`);

  // Per-carer hours on a Supported Living house shift, when they differ from
  // the visit's own times. Nullable: null means "the visit's times".
  await prisma.$executeRawUnsafe(`ALTER TABLE "ShiftResidentSlot" ADD COLUMN IF NOT EXISTS "startTime" TEXT`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "ShiftResidentSlot" ADD COLUMN IF NOT EXISTS "endTime" TEXT`);

  // The three client-safety fields the CQC gap list called out: allergies,
  // resuscitation status, and Accessible Information Standard needs. All
  // nullable - blank must stay readable as "not recorded".
  for (const col of ['allergies', 'dnacprStatus', 'dnacprLocation', 'communicationNeeds', 'communicationNotes']) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "ServiceUser" ADD COLUMN IF NOT EXISTS "${col}" TEXT`);
  }

  // SafeguardingConcern - the Reg 13 log. This deploy does not run
  // `prisma db push`, so create the table and its indexes directly. No
  // DB-level foreign keys: Prisma resolves the relations through the scalar
  // columns, and leaving the constraints out keeps this create
  // order-independent and idempotent.
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "SafeguardingConcern" (
      "id"              TEXT PRIMARY KEY,
      "companyId"       TEXT,
      "serviceUserId"   TEXT,
      "personAtRisk"    TEXT,
      "raisedById"      TEXT NOT NULL,
      "raisedByName"    TEXT,
      "source"          TEXT NOT NULL DEFAULT 'CARER',
      "occurredAt"      TIMESTAMP(3),
      "raisedAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "harmTypes"       TEXT NOT NULL DEFAULT '[]',
      "description"     TEXT NOT NULL,
      "immediateAction" TEXT,
      "staffInvolvedId" TEXT,
      "referredToLA"    BOOLEAN NOT NULL DEFAULT false,
      "laName"          TEXT,
      "laReference"     TEXT,
      "laReferralDate"  TIMESTAMP(3),
      "cqcNotified"     BOOLEAN NOT NULL DEFAULT false,
      "cqcNotifiedDate" TIMESTAMP(3),
      "cqcReference"    TEXT,
      "policeInformed"  BOOLEAN NOT NULL DEFAULT false,
      "policeReference" TEXT,
      "status"          TEXT NOT NULL DEFAULT 'OPEN',
      "outcome"         TEXT,
      "lessonsLearned"  TEXT,
      "closedAt"        TIMESTAMP(3),
      "closedById"      TEXT,
      "attachments"     TEXT NOT NULL DEFAULT '[]',
      "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "SafeguardingConcern_companyId_status_idx" ON "SafeguardingConcern"("companyId", "status")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "SafeguardingConcern_companyId_raisedAt_idx" ON "SafeguardingConcern"("companyId", "raisedAt")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "SafeguardingConcern_serviceUserId_idx" ON "SafeguardingConcern"("serviceUserId")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "SafeguardingConcern_raisedById_idx" ON "SafeguardingConcern"("raisedById")`);
  // Added after the table shipped, so guarded separately from the create above.
  await prisma.$executeRawUnsafe(`ALTER TABLE "SafeguardingConcern" ADD COLUMN IF NOT EXISTS "kind" TEXT NOT NULL DEFAULT 'CONCERN'`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "SafeguardingConcern" ADD COLUMN IF NOT EXISTS "confidential" BOOLEAN NOT NULL DEFAULT false`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "OrgSettings" ADD COLUMN IF NOT EXISTS "safeguardingLeadId" TEXT`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "OrgSettings" ADD COLUMN IF NOT EXISTS "safeguardingContacts" TEXT`);
  // Shipped NOT NULL DEFAULT '' for about an hour. The shared settings handler
  // turns an empty string into null, so an empty contacts box failed the whole
  // settings save. Relaxed to match every other optional string on this table.
  await prisma.$executeRawUnsafe(`ALTER TABLE "OrgSettings" ALTER COLUMN "safeguardingContacts" DROP NOT NULL`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "OrgSettings" ALTER COLUMN "safeguardingContacts" DROP DEFAULT`);

  // A service account is a machine's login. It must not be counted as staff.
  await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "serviceAccount" BOOLEAN NOT NULL DEFAULT false`);

  // A manager's judgement on a CQC quality statement. One row per review,
  // never updated, so the table is the audit trail.
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "StatementReview" (
      "companyId" TEXT,
      "id" TEXT NOT NULL,
      "statementKey" TEXT NOT NULL,
      "status" TEXT NOT NULL,
      "rationale" TEXT NOT NULL,
      "evidence" TEXT,
      "systemStatusAtReview" TEXT,
      "reviewedById" TEXT NOT NULL,
      "reviewedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "StatementReview_pkey" PRIMARY KEY ("id")
    )
  `);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "StatementReview_companyId_statementKey_idx" ON "StatementReview"("companyId", "statementKey")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "StatementReview_companyId_reviewedAt_idx" ON "StatementReview"("companyId", "reviewedAt")`);

  // Care audits and the service improvement plan (Reg 17).
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "Audit" (
      "companyId" TEXT,
      "id" TEXT NOT NULL,
      "type" TEXT NOT NULL,
      "title" TEXT,
      "scope" TEXT,
      "periodStart" TIMESTAMP(3),
      "periodEnd" TIMESTAMP(3),
      "auditedById" TEXT NOT NULL,
      "auditedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "score" INTEGER,
      "maxScore" INTEGER,
      "findings" TEXT,
      "nextDueDate" TIMESTAMP(3),
      "status" TEXT NOT NULL DEFAULT 'OPEN',
      "attachments" TEXT NOT NULL DEFAULT '[]',
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "Audit_pkey" PRIMARY KEY ("id")
    )
  `);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Audit_companyId_type_idx" ON "Audit"("companyId", "type")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Audit_companyId_nextDueDate_idx" ON "Audit"("companyId", "nextDueDate")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Audit_companyId_auditedAt_idx" ON "Audit"("companyId", "auditedAt")`);

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "ImprovementAction" (
      "companyId" TEXT,
      "id" TEXT NOT NULL,
      "title" TEXT NOT NULL,
      "detail" TEXT,
      "source" TEXT NOT NULL DEFAULT 'OTHER',
      "auditId" TEXT,
      "ownerId" TEXT,
      "dueDate" TIMESTAMP(3),
      "priority" TEXT NOT NULL DEFAULT 'MEDIUM',
      "status" TEXT NOT NULL DEFAULT 'OPEN',
      "evidence" TEXT,
      "completedAt" TIMESTAMP(3),
      "completedById" TEXT,
      "createdById" TEXT NOT NULL,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "ImprovementAction_pkey" PRIMARY KEY ("id")
    )
  `);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "ImprovementAction_companyId_status_idx" ON "ImprovementAction"("companyId", "status")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "ImprovementAction_companyId_dueDate_idx" ON "ImprovementAction"("companyId", "dueDate")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "ImprovementAction_auditId_idx" ON "ImprovementAction"("auditId")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "ImprovementAction_ownerId_idx" ON "ImprovementAction"("ownerId")`);

  // The policy library and its signatures (Reg 17).
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "Policy" (
      "companyId" TEXT,
      "id" TEXT NOT NULL,
      "title" TEXT NOT NULL,
      "reference" TEXT,
      "category" TEXT NOT NULL DEFAULT 'OTHER',
      "bodyText" TEXT,
      "attachments" TEXT NOT NULL DEFAULT '[]',
      "version" TEXT NOT NULL DEFAULT '1.0',
      "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "reviewDate" TIMESTAMP(3),
      "audience" TEXT NOT NULL DEFAULT 'ALL',
      "requiresAck" BOOLEAN NOT NULL DEFAULT true,
      "status" TEXT NOT NULL DEFAULT 'DRAFT',
      "ownerId" TEXT,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "Policy_pkey" PRIMARY KEY ("id")
    )
  `);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Policy_companyId_status_idx" ON "Policy"("companyId", "status")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Policy_companyId_reviewDate_idx" ON "Policy"("companyId", "reviewDate")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Policy_companyId_category_idx" ON "Policy"("companyId", "category")`);

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "PolicyAcknowledgement" (
      "companyId" TEXT,
      "id" TEXT NOT NULL,
      "policyId" TEXT NOT NULL,
      "userId" TEXT NOT NULL,
      "version" TEXT NOT NULL,
      "signedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "PolicyAcknowledgement_pkey" PRIMARY KEY ("id")
    )
  `);
  // One signature per person per version. Stops a double tap on a bad signal
  // writing the same agreement twice.
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "PolicyAcknowledgement_policyId_userId_version_key" ON "PolicyAcknowledgement"("policyId", "userId", "version")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "PolicyAcknowledgement_companyId_userId_idx" ON "PolicyAcknowledgement"("companyId", "userId")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "PolicyAcknowledgement_policyId_idx" ON "PolicyAcknowledgement"("policyId")`);

  // The daily charts: food, fluid, repositioning, continence and skin.
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "CareChartEntry" (
      "companyId" TEXT,
      "id" TEXT NOT NULL,
      "serviceUserId" TEXT NOT NULL,
      "kind" TEXT NOT NULL,
      "recordedById" TEXT NOT NULL,
      "shiftId" TEXT,
      "occurredAt" TIMESTAMP(3) NOT NULL,
      "amountMl" INTEGER,
      "portion" TEXT,
      "description" TEXT,
      "position" TEXT,
      "continence" TEXT,
      "incontinent" BOOLEAN NOT NULL DEFAULT false,
      "stoolScale" INTEGER,
      "padChanged" BOOLEAN NOT NULL DEFAULT false,
      "bodySite" TEXT,
      "skinFinding" TEXT,
      "refused" BOOLEAN NOT NULL DEFAULT false,
      "concern" BOOLEAN NOT NULL DEFAULT false,
      "notes" TEXT,
      "attachments" TEXT NOT NULL DEFAULT '[]',
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "CareChartEntry_pkey" PRIMARY KEY ("id")
    )
  `);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "CareChartEntry_serviceUserId_kind_occurredAt_idx" ON "CareChartEntry"("serviceUserId", "kind", "occurredAt")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "CareChartEntry_companyId_occurredAt_idx" ON "CareChartEntry"("companyId", "occurredAt")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "CareChartEntry_recordedById_idx" ON "CareChartEntry"("recordedById")`);

  // Which charts a client is on, and the two targets that make them readable.
  await prisma.$executeRawUnsafe(`ALTER TABLE "ServiceUser" ADD COLUMN IF NOT EXISTS "careCharts" TEXT NOT NULL DEFAULT '[]'`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "ServiceUser" ADD COLUMN IF NOT EXISTS "fluidTargetMl" INTEGER`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "ServiceUser" ADD COLUMN IF NOT EXISTS "repositionHours" INTEGER`);

  // Mental capacity assessments and legal authorities (MCA 2005, Reg 11).
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "CapacityAssessment" (
      "companyId" TEXT,
      "id" TEXT NOT NULL,
      "serviceUserId" TEXT NOT NULL,
      "decision" TEXT NOT NULL,
      "category" TEXT NOT NULL DEFAULT 'OTHER',
      "assessedById" TEXT NOT NULL,
      "assessedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "impairment" BOOLEAN NOT NULL DEFAULT false,
      "impairmentDetail" TEXT,
      "stepsTaken" TEXT,
      "bestTimeOfDay" TEXT,
      "communicationUsed" TEXT,
      "canUnderstand" BOOLEAN,
      "canRetain" BOOLEAN,
      "canWeigh" BOOLEAN,
      "canCommunicate" BOOLEAN,
      "evidence" TEXT,
      "outcome" TEXT,
      "reviewDate" TIMESTAMP(3),
      "biOptions" TEXT,
      "biPersonsViews" TEXT,
      "biConsulted" TEXT,
      "biLeastRestrictive" TEXT,
      "biDecision" TEXT,
      "biDecidedById" TEXT,
      "biDecidedAt" TIMESTAMP(3),
      "deprivationConcern" BOOLEAN NOT NULL DEFAULT false,
      "deprivationRaisedWith" TEXT,
      "deprivationRaisedAt" TIMESTAMP(3),
      "deprivationReference" TEXT,
      "attachments" TEXT NOT NULL DEFAULT '[]',
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "CapacityAssessment_pkey" PRIMARY KEY ("id")
    )
  `);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "CapacityAssessment_companyId_serviceUserId_idx" ON "CapacityAssessment"("companyId", "serviceUserId")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "CapacityAssessment_companyId_reviewDate_idx" ON "CapacityAssessment"("companyId", "reviewDate")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "CapacityAssessment_serviceUserId_assessedAt_idx" ON "CapacityAssessment"("serviceUserId", "assessedAt")`);

  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "LegalAuthority" (
      "companyId" TEXT,
      "id" TEXT NOT NULL,
      "serviceUserId" TEXT NOT NULL,
      "kind" TEXT NOT NULL,
      "holderName" TEXT,
      "holderContact" TEXT,
      "registered" BOOLEAN NOT NULL DEFAULT false,
      "reference" TEXT,
      "evidenceSeen" BOOLEAN NOT NULL DEFAULT false,
      "evidenceSeenAt" TIMESTAMP(3),
      "evidenceSeenById" TEXT,
      "scope" TEXT,
      "notes" TEXT,
      "active" BOOLEAN NOT NULL DEFAULT true,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "LegalAuthority_pkey" PRIMARY KEY ("id")
    )
  `);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "LegalAuthority_companyId_serviceUserId_idx" ON "LegalAuthority"("companyId", "serviceUserId")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "LegalAuthority_serviceUserId_kind_idx" ON "LegalAuthority"("serviceUserId", "kind")`);

  // The complaints and compliments log (Reg 16). Same shape as the
  // safeguarding table: created here rather than by a migration, so a deploy
  // brings its own table with it.
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "Complaint" (
      "companyId" TEXT,
      "id" TEXT NOT NULL,
      "kind" TEXT NOT NULL DEFAULT 'COMPLAINT',
      "reference" TEXT,
      "serviceUserId" TEXT,
      "staffInvolvedId" TEXT,
      "complainantName" TEXT,
      "complainantContact" TEXT,
      "relationship" TEXT NOT NULL DEFAULT 'CLIENT',
      "channel" TEXT NOT NULL DEFAULT 'PHONE',
      "receivedById" TEXT NOT NULL,
      "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "occurredAt" TIMESTAMP(3),
      "categories" TEXT NOT NULL DEFAULT '[]',
      "summary" TEXT NOT NULL,
      "acknowledgedAt" TIMESTAMP(3),
      "investigation" TEXT,
      "outcome" TEXT,
      "respondedAt" TIMESTAMP(3),
      "actionsTaken" TEXT,
      "lessonsLearned" TEXT,
      "ombudsmanSignposted" BOOLEAN NOT NULL DEFAULT false,
      "escalatedToOmbudsman" BOOLEAN NOT NULL DEFAULT false,
      "ombudsmanReference" TEXT,
      "status" TEXT NOT NULL DEFAULT 'OPEN',
      "closedAt" TIMESTAMP(3),
      "closedById" TEXT,
      "attachments" TEXT NOT NULL DEFAULT '[]',
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "Complaint_pkey" PRIMARY KEY ("id")
    )
  `);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Complaint_companyId_status_idx" ON "Complaint"("companyId", "status")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Complaint_companyId_receivedAt_idx" ON "Complaint"("companyId", "receivedAt")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Complaint_companyId_kind_idx" ON "Complaint"("companyId", "kind")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Complaint_serviceUserId_idx" ON "Complaint"("serviceUserId")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Complaint_receivedById_idx" ON "Complaint"("receivedById")`);

  // Duty of candour (Reg 20) and RIDDOR, on the incident they belong to.
  //
  // candourRequired is deliberately NULLABLE rather than defaulting to false:
  // "nobody has decided yet" and "decided, not required" are different states,
  // and only the first one is a thing the dashboard should chase. A boolean
  // defaulting to false would silently report every historic incident as
  // considered and cleared.
  for (const col of ['candourRequired', 'riddorRequired']) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "Incident" ADD COLUMN IF NOT EXISTS "${col}" BOOLEAN`);
  }
  for (const col of ['candourToldAt', 'candourWrittenAt', 'candourOutcomeAt', 'riddorReportedAt']) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "Incident" ADD COLUMN IF NOT EXISTS "${col}" TIMESTAMP(3)`);
  }
  for (const col of ['candourHarm', 'candourToldWho', 'candourNotes', 'riddorRef']) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "Incident" ADD COLUMN IF NOT EXISTS "${col}" TEXT`);
  }
  await prisma.$executeRawUnsafe(`ALTER TABLE "Incident" ADD COLUMN IF NOT EXISTS "candourApology" BOOLEAN NOT NULL DEFAULT false`);
  // Drives the dashboard check for incidents still awaiting a candour decision.
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Incident_companyId_candourRequired_idx" ON "Incident"("companyId", "candourRequired")`);

  // Expiry date on a stored document (DBS, passport, visa, driving licence,
  // insurance). Nullable: most documents never expire.
  await prisma.$executeRawUnsafe(`ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "expiresAt" TIMESTAMP(3)`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Document_companyId_expiresAt_idx" ON "Document"("companyId", "expiresAt")`);
  // Editable training-course list ('[]' = use built-in defaults).
  await prisma.$executeRawUnsafe(`ALTER TABLE "OrgSettings" ADD COLUMN IF NOT EXISTS "trainingCourses" TEXT NOT NULL DEFAULT '[]'`);
  // Master switch for carer shift swaps/cover — false freezes the rota (payroll).
  await prisma.$executeRawUnsafe(`ALTER TABLE "OrgSettings" ADD COLUMN IF NOT EXISTS "handoversEnabled" BOOLEAN NOT NULL DEFAULT true`);
  // Undo support on the audit log: undoData is a JSON snapshot the reversal needs
  // (e.g. the full deleted visit rows for a SHIFT_DELETED entry); undoneAt/
  // undoneById stamp when and by whom the entry was undone (null = still undoable).
  await prisma.$executeRawUnsafe(`ALTER TABLE "AuditLog" ADD COLUMN IF NOT EXISTS "undoData" TEXT`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "AuditLog" ADD COLUMN IF NOT EXISTS "undoneAt" TIMESTAMP(3)`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "AuditLog" ADD COLUMN IF NOT EXISTS "undoneById" TEXT`);
  // Care plan: custom task sections beyond the four standard slots (JSON array).
  await prisma.$executeRawUnsafe(`ALTER TABLE "CarePlan" ADD COLUMN IF NOT EXISTS "tasksExtra" TEXT NOT NULL DEFAULT '[]'`);
  // Money handling: opt-in flag + opening balance for a client's finance ledger.
  await prisma.$executeRawUnsafe(`ALTER TABLE "ServiceUser" ADD COLUMN IF NOT EXISTS "handlesMoney" BOOLEAN NOT NULL DEFAULT false`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "ServiceUser" ADD COLUMN IF NOT EXISTS "financeOpeningBalance" DOUBLE PRECISION NOT NULL DEFAULT 0`);
  // Financial transactions table. Created here (idempotent) as a safety net so
  // the feature works even where the deploy doesn't run `prisma db push`. Scalar
  // columns only (no FK constraints) — the app enforces tenant scope and
  // relations. Matches the FinancialTransaction Prisma model.
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "FinancialTransaction" (
      "id"              TEXT PRIMARY KEY,
      "companyId"       TEXT,
      "serviceUserId"   TEXT NOT NULL,
      "shiftId"         TEXT,
      "userId"          TEXT,
      "date"            TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "description"     TEXT NOT NULL,
      "amountIn"        DOUBLE PRECISION NOT NULL DEFAULT 0,
      "amountOut"       DOUBLE PRECISION NOT NULL DEFAULT 0,
      "receiptKey"      TEXT,
      "receiptName"     TEXT,
      "clientSignature" TEXT,
      "unableToSign"    BOOLEAN NOT NULL DEFAULT false,
      "unableReason"    TEXT,
      "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  // Office corrections to a ledger entry (added after the table shipped).
  await prisma.$executeRawUnsafe(`ALTER TABLE "FinancialTransaction" ADD COLUMN IF NOT EXISTS "editedAt" TIMESTAMP(3)`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "FinancialTransaction" ADD COLUMN IF NOT EXISTS "editedById" TEXT`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "FinancialTransaction" ADD COLUMN IF NOT EXISTS "editedByName" TEXT`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "FinancialTransaction_companyId_idx" ON "FinancialTransaction"("companyId")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "FinancialTransaction_serviceUserId_date_idx" ON "FinancialTransaction"("serviceUserId","date")`);
  // Per-person permission override (JSON array of capability keys; null = follow role).
  await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "permissionsOverride" TEXT`);
  // Staff emergency contact address.
  await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "emergencyContactAddress" TEXT`);
  // Recruitment category (LOCAL | OVERSEAS) — drives overseas-only staff-file docs.
  await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "staffType" TEXT NOT NULL DEFAULT 'LOCAL'`);
  // Care vs office staff - scopes which staff-file checks apply.
  await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "staffRole" TEXT NOT NULL DEFAULT 'CARE'`);
  // Right to work check record (date/method/who) - the statutory excuse needs
  // the check, not just a stored copy of the document.
  await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "rightToWorkCheckedAt" TIMESTAMP(3)`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "rightToWorkCheckedBy" TEXT`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "rightToWorkMethod" TEXT`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "rightToWorkDocument" TEXT`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "rightToWorkNote" TEXT`);
  // Per-person "not required" waivers on staff-file checks (JSON).
  await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "complianceWaivers" TEXT`);
  // Employment Gap History Form. JSONB to match fitForWork, which Prisma maps
  // Json to on Postgres - TEXT here would read back as a quoted string.
  await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "employmentHistory" JSONB`);
  // DBS record fields (one current certificate per staff member) — mirrors the
  // office DBS Database & Risk Assessment register.
  await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "dbsCertificateNo" TEXT`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "dbsPositionApplied" TEXT`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "dbsDateOfIssue" TIMESTAMP(3)`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "dbsRiskLevel" TEXT`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "dbsIssuedBy" TEXT`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "dbsAppointingManager" TEXT`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "dbsOffenceDisclosed" TEXT`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "dbsOffenceDate" TIMESTAMP(3)`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "dbsNotes" TEXT`);
  // Out of scope for supervision and spot checks, with the reason recorded.
  await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "employmentStartDate" TIMESTAMP(3)`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "supervisionExempt" BOOLEAN NOT NULL DEFAULT false`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "supervisionExemptReason" TEXT`);
  // Training: month-only display flag (day is a placeholder), set on import.
  await prisma.$executeRawUnsafe(`ALTER TABLE "Training" ADD COLUMN IF NOT EXISTS "monthOnly" BOOLEAN NOT NULL DEFAULT false`);
  // Care plan: extra named calls beyond the four standard slots (JSON array of
  // { name, when }) — e.g. Shopping, Domestic, GP appointment.
  await prisma.$executeRawUnsafe(`ALTER TABLE "CarePlan" ADD COLUMN IF NOT EXISTS "extraCalls" TEXT NOT NULL DEFAULT '[]'`);
  // Care delivery model (visit-based domiciliary vs supported living).
  await prisma.$executeRawUnsafe(`ALTER TABLE "ServiceUser" ADD COLUMN IF NOT EXISTS "careType" TEXT NOT NULL DEFAULT 'DOMICILIARY'`);
  // Renamed the non-domiciliary model from live-in to supported living.
  await prisma.$executeRawUnsafe(`UPDATE "ServiceUser" SET "careType"='SUPPORTED_LIVING' WHERE "careType"='LIVE_IN'`);
  // Supported living: separate housing provider / tenancy details.
  for (const col of ['housingProvider', 'housingScheme', 'housingOfficerName', 'housingOfficerPhone', 'housingOfficerEmail', 'tenancyRef']) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "ServiceUser" ADD COLUMN IF NOT EXISTS "${col}" TEXT`);
  }
  await prisma.$executeRawUnsafe(`ALTER TABLE "ServiceUser" ADD COLUMN IF NOT EXISTS "tenancyStartDate" TIMESTAMP(3)`);
  // Date the person started receiving care (nullable).
  await prisma.$executeRawUnsafe(`ALTER TABLE "ServiceUser" ADD COLUMN IF NOT EXISTS "serviceStartDate" TIMESTAMP(3)`);
  // Council-agreed hours of care per week (care package) — for the required-vs-scheduled report.
  await prisma.$executeRawUnsafe(`ALTER TABLE "ServiceUser" ADD COLUMN IF NOT EXISTS "contractedWeeklyHours" DOUBLE PRECISION`);
  // Blister pack (MDS/dosette) support on medications: a flag and the free-text
  // list of what's inside the pack.
  await prisma.$executeRawUnsafe(`ALTER TABLE "Medication" ADD COLUMN IF NOT EXISTS "isBlisterPack" BOOLEAN NOT NULL DEFAULT false`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "Medication" ADD COLUMN IF NOT EXISTS "packContents" TEXT`);
  // Which weekdays a med is due (JSON array of 0-6, 0=Sun). Empty = every day.
  await prisma.$executeRawUnsafe(`ALTER TABLE "Medication" ADD COLUMN IF NOT EXISTS "daysOfWeek" TEXT NOT NULL DEFAULT '[]'`);
  // "Every N days" schedule (>=2 = every N days from start/created; 0 = weekday mode).
  await prisma.$executeRawUnsafe(`ALTER TABLE "Medication" ADD COLUMN IF NOT EXISTS "intervalDays" INTEGER NOT NULL DEFAULT 0`);
  // Site display order on the schedule (lower = first). "order" is a reserved
  // word so it must stay double-quoted.
  await prisma.$executeRawUnsafe(`ALTER TABLE "Site" ADD COLUMN IF NOT EXISTS "order" INTEGER NOT NULL DEFAULT 0`);
  // Supported-living scheme: a flag on the site + its housing provider details.
  await prisma.$executeRawUnsafe(`ALTER TABLE "Site" ADD COLUMN IF NOT EXISTS "supportedLiving" BOOLEAN NOT NULL DEFAULT false`);
  for (const col of ['housingProvider', 'housingOfficerName', 'housingOfficerPhone', 'housingOfficerEmail']) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "Site" ADD COLUMN IF NOT EXISTS "${col}" TEXT`);
  }
  // Supervision.nextReviewDate — the table is created by db push; guard the
  // column in case the table already existed from an earlier deploy.
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "Supervision" ADD COLUMN IF NOT EXISTS "nextReviewDate" TIMESTAMP(3)`);
    // "paper" historic supervisions: a source marker + an optional note.
    await prisma.$executeRawUnsafe(`ALTER TABLE "Supervision" ADD COLUMN IF NOT EXISTS "source" TEXT NOT NULL DEFAULT 'form'`);
    await prisma.$executeRawUnsafe(`ALTER TABLE "Supervision" ADD COLUMN IF NOT EXISTS "note" TEXT`);
  } catch { /* table not created yet on this deploy; db push adds it with the column */ }
  // "paper" historic entries for spot checks and reviews: a source marker so the
  // schedule can be seeded from checks/reviews already held on paper.
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "SpotCheck" ADD COLUMN IF NOT EXISTS "source" TEXT NOT NULL DEFAULT 'form'`);
    await prisma.$executeRawUnsafe(`ALTER TABLE "Review" ADD COLUMN IF NOT EXISTS "source" TEXT NOT NULL DEFAULT 'form'`);
    // Service user + supervisor signatures on the 6-week / quarterly review forms.
    await prisma.$executeRawUnsafe(`ALTER TABLE "Review" ADD COLUMN IF NOT EXISTS "serviceUserSig" TEXT`);
    await prisma.$executeRawUnsafe(`ALTER TABLE "Review" ADD COLUMN IF NOT EXISTS "supervisorSig" TEXT`);
  } catch { /* tables not created yet on this deploy; db push adds them with the column */ }

  // Supported Living house shifts. A shift booked against the HOUSE rather than
  // one resident carries siteId instead of serviceUserId; ShiftResidentSlot
  // records one row per required carer per resident, so a house mixing a 2:1
  // and a 1:1 can evidence which carers belong to which funded package.
  // No DB-level foreign keys, matching the other tables created here: Prisma
  // resolves the relations via the scalar columns, and leaving the constraints
  // out keeps this create order-independent and idempotent.
  await prisma.$executeRawUnsafe(`ALTER TABLE "Shift" ADD COLUMN IF NOT EXISTS "siteId" TEXT`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Shift_companyId_siteId_date_idx" ON "Shift"("companyId", "siteId", "date")`);
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "ShiftResidentSlot" (
      "id"            TEXT PRIMARY KEY,
      "companyId"     TEXT,
      "shiftId"       TEXT NOT NULL,
      "serviceUserId" TEXT NOT NULL,
      "userId"        TEXT,
      "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "ShiftResidentSlot_companyId_idx" ON "ShiftResidentSlot"("companyId")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "ShiftResidentSlot_shiftId_idx" ON "ShiftResidentSlot"("shiftId")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "ShiftResidentSlot_companyId_serviceUserId_idx" ON "ShiftResidentSlot"("companyId", "serviceUserId")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "ShiftResidentSlot_userId_idx" ON "ShiftResidentSlot"("userId")`);

  // ShiftHandover — carer-to-carer cover requests. This deploy doesn't run
  // `prisma db push`, so create the table (and its indexes) directly. No DB-level
  // foreign keys: Prisma resolves relations via the scalar columns, and skipping
  // the constraints keeps this create order-independent and idempotent.
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "ShiftHandover" (
      "id"          TEXT PRIMARY KEY,
      "companyId"   TEXT,
      "shiftId"     TEXT NOT NULL,
      "fromUserId"  TEXT NOT NULL,
      "toUserId"    TEXT NOT NULL,
      "reason"      TEXT,
      "status"      TEXT NOT NULL DEFAULT 'PENDING',
      "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "respondedAt" TIMESTAMP(3)
    )
  `);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "ShiftHandover_companyId_idx" ON "ShiftHandover"("companyId")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "ShiftHandover_toUserId_status_idx" ON "ShiftHandover"("toUserId", "status")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "ShiftHandover_shiftId_idx" ON "ShiftHandover"("shiftId")`);

  // Announcement — manager messages to the carer app (broadcast or to one carer).
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "Announcement" (
      "id"           TEXT PRIMARY KEY,
      "companyId"    TEXT,
      "title"        TEXT,
      "body"         TEXT NOT NULL,
      "authorId"     TEXT,
      "authorName"   TEXT NOT NULL,
      "targetUserId" TEXT,
      "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await prisma.$executeRawUnsafe(`ALTER TABLE "Announcement" ADD COLUMN IF NOT EXISTS "targetUserIds" TEXT NOT NULL DEFAULT '[]'`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Announcement_companyId_idx" ON "Announcement"("companyId")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Announcement_targetUserId_idx" ON "Announcement"("targetUserId")`);

  // Run — a named group of calls (a round/route) worked by a default team.
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "Run" (
      "id"        TEXT PRIMARY KEY,
      "companyId" TEXT,
      "name"      TEXT NOT NULL,
      "color"     TEXT,
      "order"     INTEGER NOT NULL DEFAULT 0,
      "active"    BOOLEAN NOT NULL DEFAULT true,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Run_companyId_idx" ON "Run"("companyId")`);
  // Tag on each shift for the run it belongs to (nullable — most calls have none).
  await prisma.$executeRawUnsafe(`ALTER TABLE "Shift" ADD COLUMN IF NOT EXISTS "runId" TEXT`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Shift_companyId_runId_idx" ON "Shift"("companyId", "runId")`);
  // Implicit many-to-many join for a run's default team (Prisma "_RunCarers":
  // A = Run.id, B = User.id, alphabetical). Shape must match what Prisma expects
  // for implicit m2m: an (A,B) unique index and an index on B.
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "_RunCarers" (
      "A" TEXT NOT NULL,
      "B" TEXT NOT NULL
    )
  `);
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "_RunCarers_AB_unique" ON "_RunCarers"("A", "B")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "_RunCarers_B_index" ON "_RunCarers"("B")`);

  // ServicePlanTemplate — per-company editable Personal Service Plan questions.
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "ServicePlanTemplate" (
      "id"          TEXT PRIMARY KEY,
      "companyId"   TEXT,
      "sections"    TEXT NOT NULL DEFAULT '[]',
      "updatedById" TEXT,
      "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "ServicePlanTemplate_companyId_key" ON "ServicePlanTemplate"("companyId")`);

  // ServicePlanVersion — immutable signed snapshots (CQC audit trail).
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "ServicePlanVersion" (
      "id"            TEXT PRIMARY KEY,
      "companyId"     TEXT,
      "serviceUserId" TEXT NOT NULL,
      "sections"      TEXT NOT NULL,
      "data"          TEXT NOT NULL,
      "label"         TEXT,
      "signedByName"  TEXT,
      "createdById"   TEXT,
      "createdByName" TEXT NOT NULL,
      "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "ServicePlanVersion_companyId_idx" ON "ServicePlanVersion"("companyId")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "ServicePlanVersion_serviceUserId_idx" ON "ServicePlanVersion"("serviceUserId")`);

  // CarePlanVersion — immutable dated snapshots of a completed care-plan review.
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "CarePlanVersion" (
      "id"            TEXT PRIMARY KEY,
      "companyId"     TEXT,
      "serviceUserId" TEXT NOT NULL,
      "data"          TEXT NOT NULL,
      "label"         TEXT,
      "reviewDate"    TIMESTAMP(3),
      "createdById"   TEXT,
      "createdByName" TEXT NOT NULL,
      "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "CarePlanVersion_companyId_idx" ON "CarePlanVersion"("companyId")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "CarePlanVersion_serviceUserId_idx" ON "CarePlanVersion"("serviceUserId")`);

  // LikesDislikesVersion — immutable dated snapshots of a completed Likes & Dislikes review.
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "LikesDislikesVersion" (
      "id"            TEXT PRIMARY KEY,
      "companyId"     TEXT,
      "serviceUserId" TEXT NOT NULL,
      "data"          TEXT NOT NULL,
      "label"         TEXT,
      "reviewDate"    TIMESTAMP(3),
      "createdById"   TEXT,
      "createdByName" TEXT NOT NULL,
      "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "LikesDislikesVersion_companyId_idx" ON "LikesDislikesVersion"("companyId")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "LikesDislikesVersion_serviceUserId_idx" ON "LikesDislikesVersion"("serviceUserId")`);

  // RiskAssessmentVersion — immutable dated snapshots of a completed Risk
  // Assessment review. One shared table for the whole family, keyed by "type".
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "RiskAssessmentVersion" (
      "id"            TEXT PRIMARY KEY,
      "companyId"     TEXT,
      "serviceUserId" TEXT NOT NULL,
      "type"          TEXT NOT NULL,
      "data"          TEXT NOT NULL,
      "label"         TEXT,
      "reviewDate"    TIMESTAMP(3),
      "createdById"   TEXT,
      "createdByName" TEXT NOT NULL,
      "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "RiskAssessmentVersion_companyId_idx" ON "RiskAssessmentVersion"("companyId")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "RiskAssessmentVersion_serviceUserId_type_idx" ON "RiskAssessmentVersion"("serviceUserId", "type")`);

  // RiskAssessment — a client's completed risk assessment(s), one per type.
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "RiskAssessment" (
      "id"            TEXT PRIMARY KEY,
      "companyId"     TEXT,
      "serviceUserId" TEXT NOT NULL,
      "type"          TEXT NOT NULL,
      "data"          TEXT NOT NULL DEFAULT '{}',
      "updatedById"   TEXT,
      "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "RiskAssessment_serviceUserId_type_key" ON "RiskAssessment"("serviceUserId", "type")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "RiskAssessment_companyId_idx" ON "RiskAssessment"("companyId")`);

  // Placement — a live-in carer's stay block for a client. No DB-level FK
  // (Prisma resolves via the scalar ids); created here to keep the deploy
  // migration-free and idempotent.
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "Placement" (
      "id"            TEXT PRIMARY KEY,
      "companyId"     TEXT,
      "serviceUserId" TEXT NOT NULL,
      "carerId"       TEXT NOT NULL,
      "startDate"     TIMESTAMP(3) NOT NULL,
      "endDate"       TIMESTAMP(3) NOT NULL,
      "nightType"     TEXT NOT NULL DEFAULT 'SLEEP_IN',
      "status"        TEXT NOT NULL DEFAULT 'SCHEDULED',
      "note"          TEXT,
      "createdById"   TEXT,
      "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Placement_companyId_idx" ON "Placement"("companyId")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Placement_serviceUserId_idx" ON "Placement"("serviceUserId")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Placement_carerId_idx" ON "Placement"("carerId")`);

  // SupportLogEntry — supported-living running support log (many per shift).
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "SupportLogEntry" (
      "id"            TEXT PRIMARY KEY,
      "companyId"     TEXT,
      "serviceUserId" TEXT NOT NULL,
      "shiftId"       TEXT,
      "userId"        TEXT,
      "userName"      TEXT NOT NULL,
      "body"          TEXT NOT NULL,
      "domains"       TEXT NOT NULL DEFAULT '[]',
      "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "SupportLogEntry_companyId_idx" ON "SupportLogEntry"("companyId")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "SupportLogEntry_serviceUserId_idx" ON "SupportLogEntry"("serviceUserId")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "SupportLogEntry_shiftId_idx" ON "SupportLogEntry"("shiftId")`);

  // LiveInDailyLog — the live-in carer's daily diary, one row per (placement, day).
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "LiveInDailyLog" (
      "id"            TEXT PRIMARY KEY,
      "companyId"     TEXT,
      "placementId"   TEXT NOT NULL,
      "serviceUserId" TEXT NOT NULL,
      "carerId"       TEXT NOT NULL,
      "date"          TIMESTAMP(3) NOT NULL,
      "data"          TEXT NOT NULL DEFAULT '{}',
      "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "LiveInDailyLog_placementId_date_key" ON "LiveInDailyLog"("placementId", "date")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "LiveInDailyLog_companyId_idx" ON "LiveInDailyLog"("companyId")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "LiveInDailyLog_placementId_idx" ON "LiveInDailyLog"("placementId")`);

  // ServiceUserNote — per-client office notes (council / social-work updates etc.).
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "ServiceUserNote" (
      "id"            TEXT PRIMARY KEY,
      "companyId"     TEXT,
      "serviceUserId" TEXT NOT NULL,
      "category"      TEXT NOT NULL DEFAULT 'GENERAL',
      "body"          TEXT NOT NULL,
      "pinned"        BOOLEAN NOT NULL DEFAULT false,
      "createdById"   TEXT,
      "createdByName" TEXT NOT NULL,
      "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "ServiceUserNote_companyId_idx" ON "ServiceUserNote"("companyId")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "ServiceUserNote_serviceUserId_idx" ON "ServiceUserNote"("serviceUserId")`);

  // RespitePeriod — a client's away/respite window. No DB-level FK (Prisma
  // resolves the relation via serviceUserId); creating the table here keeps the
  // deploy migration-free and idempotent.
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "RespitePeriod" (
      "id"             TEXT PRIMARY KEY,
      "companyId"      TEXT,
      "serviceUserId"  TEXT NOT NULL,
      "startAt"        TIMESTAMP(3) NOT NULL,
      "endAt"          TIMESTAMP(3) NOT NULL,
      "note"           TEXT,
      "cancelledCount" INTEGER NOT NULL DEFAULT 0,
      "createdById"    TEXT,
      "createdByName"  TEXT NOT NULL,
      "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "RespitePeriod_companyId_idx" ON "RespitePeriod"("companyId")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "RespitePeriod_serviceUserId_idx" ON "RespitePeriod"("serviceUserId")`);
  // Hospital admissions reuse this table: a type discriminator, and the ids of
  // the visits the period cancelled (so a return date can be extended/reduced,
  // restoring exactly those visits).
  await prisma.$executeRawUnsafe(`ALTER TABLE "RespitePeriod" ADD COLUMN IF NOT EXISTS "type" TEXT NOT NULL DEFAULT 'RESPITE'`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "RespitePeriod" ADD COLUMN IF NOT EXISTS "cancelledShiftIds" TEXT NOT NULL DEFAULT '[]'`);
  // Cached review-due date on the three documents that carry one inside their
  // JSON blob. Nullable because plenty of records legitimately have no review
  // date; rebuildReviewDueAt() fills it in. See lib/reviewDue.ts.
  await prisma.$executeRawUnsafe(`ALTER TABLE "RiskAssessment" ADD COLUMN IF NOT EXISTS "reviewDueAt" TIMESTAMP(3)`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "PersonalServicePlan" ADD COLUMN IF NOT EXISTS "reviewDueAt" TIMESTAMP(3)`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "LikesDislikes" ADD COLUMN IF NOT EXISTS "reviewDueAt" TIMESTAMP(3)`);
  // Prescribed spacing for an as-required medicine. See lib/doseSpacing.ts.
  await prisma.$executeRawUnsafe(`ALTER TABLE "Medication" ADD COLUMN IF NOT EXISTS "minGapHours" INTEGER`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "Medication" ADD COLUMN IF NOT EXISTS "maxPer24h" INTEGER`);

  // Performance indexes for large Shift tables. Series-wide carer changes and
  // series deletes match a visit by (company, serviceUser, date); series ops
  // group/filter by seriesId. Without these, a big rota is fully scanned on
  // every "assign to all future", which is what pushes those saves past the
  // request timeout. Built CONCURRENTLY so the live table isn't write-locked
  // while the index is created, and wrapped so any hiccup never blocks startup
  // (a no-op on the next boot once the index exists).
  const shiftIndexes: [string, string][] = [
    ['Shift_companyId_serviceUserId_date_idx', `"companyId","serviceUserId","date"`],
    ['Shift_seriesId_idx', `"seriesId"`],
  ];
  for (const [name, cols] of shiftIndexes) {
    // Prefer CONCURRENTLY (no write-lock), but that fails through a connection
    // pooler ("cannot run inside a transaction block") — and Neon's pooled
    // endpoint would hit exactly that. Fall back to a plain CREATE INDEX, which
    // works everywhere; on these table sizes the brief lock is negligible. The
    // whole thing is guarded so a hiccup never blocks startup.
    try {
      await prisma.$executeRawUnsafe(`CREATE INDEX CONCURRENTLY IF NOT EXISTS "${name}" ON "Shift"(${cols})`);
    } catch {
      try {
        await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "${name}" ON "Shift"(${cols})`);
        console.log(`Created Shift index ${name} (plain).`);
      } catch (e) {
        console.error(`Shift index ${name} guard skipped:`, (e as Error).message);
      }
    }
  }

  // One clock record per carer per call. A concurrent double clock-in (double
  // tap / offline retry) could otherwise slip two creates past the app-level
  // check and strand a duplicate open record, which then blocked the carer with
  // "you're still clocked in on your current call". This partial unique index
  // makes the DB reject the second insert (clockIn catches it and returns the
  // existing record). Best-effort: if the table still holds a duplicate pair the
  // index can't be built yet, so it's guarded — startup continues, a manager
  // clears the duplicate from Attendance, and the index builds on the next boot.
  // (Records with no call — shiftId NULL — are exempt.)
  try {
    await prisma.$executeRawUnsafe(
      `CREATE UNIQUE INDEX IF NOT EXISTS "ClockRecord_userId_shiftId_key" ON "ClockRecord"("userId","shiftId") WHERE "shiftId" IS NOT NULL`,
    );
  } catch (e) {
    console.error('ClockRecord unique index guard skipped (likely an existing duplicate — clear it in Attendance, then redeploy):', (e as Error).message);
  }

  // The company code a carer types on first launch. See the OrgCode model and
  // lib/orgCode.ts. Additive only: a new table, nothing existing altered, which
  // matters because both deployments are serving live companies while this
  // ships. The codes themselves are issued by backfillOrgCodes at boot.
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "OrgCode" (
      "id"        TEXT PRIMARY KEY,
      "code"      TEXT NOT NULL,
      "companyId" TEXT,
      "name"      TEXT NOT NULL,
      "apiBase"   TEXT NOT NULL,
      "active"    BOOLEAN NOT NULL DEFAULT true,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await prisma.$executeRawUnsafe(
    `CREATE UNIQUE INDEX IF NOT EXISTS "OrgCode_code_key" ON "OrgCode"("code")`,
  );

  // Their visits must happen close to the booked time - see the two
  // timeCritical fields. The client's is the default; the visit's overrides it,
  // and is nullable because NULL means inherit.
  await prisma.$executeRawUnsafe(
    `ALTER TABLE "ServiceUser" ADD COLUMN IF NOT EXISTS "timeCritical" BOOLEAN NOT NULL DEFAULT false`,
  );
  await prisma.$executeRawUnsafe(
    `ALTER TABLE "Shift" ADD COLUMN IF NOT EXISTS "timeCritical" BOOLEAN`,
  );

  // The oldest carer-app version allowed - see OrgSettings.minCarerAppVersion.
  await prisma.$executeRawUnsafe(
    `ALTER TABLE "OrgSettings" ADD COLUMN IF NOT EXISTS "minCarerAppVersion" TEXT`,
  );

  // Attended but not delivered - see Shift.frustrated.
  await prisma.$executeRawUnsafe(
    `ALTER TABLE "Shift" ADD COLUMN IF NOT EXISTS "frustrated" BOOLEAN NOT NULL DEFAULT false`,
  );

  // Which carer-app features this company's staff see. Nullable on purpose:
  // NULL means "not worked out yet", and lib/features.ts fills it in once and
  // then leaves it alone. Existing rows are untouched by this.
  await prisma.$executeRawUnsafe(
    `ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "features" TEXT`,
  );

  // Per-document sharing - see Document.visibleToCarers / visibleToFamily.
  // NOT NULL DEFAULT false matters: every document already in the bucket must
  // come out of this closed, so turning the feature on changes nothing anyone
  // can see until the office chooses to.
  await prisma.$executeRawUnsafe(
    `ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "visibleToCarers" BOOLEAN NOT NULL DEFAULT false`,
  );
  await prisma.$executeRawUnsafe(
    `ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "visibleToFamily" BOOLEAN NOT NULL DEFAULT false`,
  );
}
