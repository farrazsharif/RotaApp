import { Response } from 'express';
import { prisma } from '../lib/prisma';
import { AuthRequest } from '../middleware/auth';
import { logAudit } from '../lib/audit';
import {
  clientWhere, clientsOnShift, clientHoursDecimal, carersForResident, shiftCarerInclude,
} from '../lib/shiftCarers';

const VAT_RATE = 0.20;
const money = (n: number) => Math.round(n * 100) / 100;

const lineInclude = {
  serviceUser: { select: { id: true, firstName: true, lastName: true } },
} as const;

export async function listInvoices(_req: AuthRequest, res: Response) {
  const invoices = await prisma.invoice.findMany({
    include: {
      funder: { select: { id: true, name: true, type: true } },
      _count: { select: { lines: true } },
      payments: { select: { amount: true } },
    },
    orderBy: { createdAt: 'desc' },
  });
  const withTotals = invoices.map(({ payments, ...inv }) => {
    const amountPaid = money(payments.reduce((s, p) => s + p.amount, 0));
    return { ...inv, amountPaid, outstanding: money(inv.total - amountPaid) };
  });
  res.json(withTotals);
}

export async function getInvoice(req: AuthRequest, res: Response) {
  const invoice = await prisma.invoice.findUnique({
    where: { id: req.params.id },
    include: {
      funder: true,
      lines: { include: lineInclude, orderBy: { date: 'asc' } },
      payments: { orderBy: { date: 'asc' } },
    },
  });
  if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
  const amountPaid = money(invoice.payments.reduce((s, p) => s + p.amount, 0));
  res.json({ ...invoice, amountPaid, outstanding: money(invoice.total - amountPaid) });
}

// Build a DRAFT invoice from every unbilled scheduled visit in the period for
// service users funded by the given funder. Marks those visits billed.
export async function generateInvoice(req: AuthRequest, res: Response) {
  const { funderId, periodStart, periodEnd, serviceUserId } = req.body;
  if (!funderId || !periodStart || !periodEnd) {
    return res.status(400).json({ error: 'funderId, periodStart and periodEnd are required' });
  }

  const funder = await prisma.funder.findUnique({ where: { id: funderId } });
  if (!funder) return res.status(400).json({ error: 'Funder not found' });

  // An optional serviceUserId narrows the invoice to a single service user.
  const arrangements = await prisma.fundingArrangement.findMany({
    where: { funderId, ...(serviceUserId ? { serviceUserId } : {}) },
    select: { serviceUserId: true, rate: true, weekendRate: true, bankHolidayRate: true, sharePercent: true },
  });
  if (arrangements.length === 0) {
    return res.status(400).json({
      error: serviceUserId ? 'That service user is not funded by this funder.' : 'No service users are funded by this funder yet.',
    });
  }
  const arrBySu = new Map(arrangements.map((a) => [a.serviceUserId, a]));
  const suIds = arrangements.map((a) => a.serviceUserId);

  const start = new Date(`${periodStart}T00:00:00`);
  const end = new Date(`${periodEnd}T23:59:59`);

  // Bank-holiday dates (YYYY-MM-DD) so each visit can pick weekday/weekend/BH rate.
  const holidayRows = await prisma.bankHoliday.findMany({ select: { date: true } });
  const holidays = new Set(holidayRows.map((h) => h.date.toISOString().slice(0, 10)));

  const shifts = await prisma.shift.findMany({
    where: {
      date: { gte: start, lte: end },
      // Both conditions are ORs, so they have to be AND-ed explicitly rather
      // than sharing one `OR` key, where the second would overwrite the first.
      AND: [
        // Matches a 1:1 visit by its client AND a house visit by its residents.
        // A plain serviceUserId test misses every house visit, which is why a
        // resident supported entirely through them produced "no unbilled
        // visits" and was never invoiced at all.
        clientWhere(suIds),
        // Bill delivered/scheduled visits, plus cancellations flagged chargeable.
        {
          OR: [
            { status: { in: ['SCHEDULED', 'COMPLETED'] } },
            { status: 'CANCELLED', cancelBillable: true },
          ],
        },
      ],
      // Unbilled *for this funder*: a visit may already be billed to a
      // different funder under split funding, but never twice to the same one.
      invoiceLines: { none: { funderId } },
    },
    include: {
      serviceUser: { select: { firstName: true, lastName: true } },
      site: { select: { name: true } },
      ...shiftCarerInclude,
    },
    orderBy: [{ serviceUserId: 'asc' }, { date: 'asc' }],
  });
  if (shifts.length === 0) {
    return res.status(400).json({ error: 'No unbilled scheduled visits in that period for this funder.' });
  }

  // One line per PERSON on the visit, not per visit.
  //
  // A 1:1 call has one client and so one line, exactly as before. A house visit
  // supports several residents at once, each commissioned separately and often
  // by different councils, so it becomes one line per resident this funder pays
  // for — billed on that resident's own funded hours, never on the house's.
  // Billing "the house" would charge resident A for the carer sitting with B.
  const lines = shifts.flatMap((s) => {
    const dateStr = s.date.toISOString().slice(0, 10);
    const day = s.date.getUTCDay(); // 0 = Sun … 6 = Sat
    const billable = clientsOnShift(s).filter((c) => arrBySu.has(c.id));

    return billable.map((client) => {
      const arr = arrBySu.get(client.id)!;
      const share = arr.sharePercent ?? 100;

      // Only this funder's share of the care hours delivered to THIS person.
      let quantity = money(clientHoursDecimal(s, client.id) * (share / 100));

      // Pick the rate for this visit's day type, falling back to the base rate.
      let unitRate = arr.rate ?? 0;
      let dayType = '';
      if (holidays.has(dateStr)) {
        unitRate = arr.bankHolidayRate ?? arr.rate ?? 0;
        dayType = ' · Bank holiday';
      } else if (day === 0 || day === 6) {
        unitRate = arr.weekendRate ?? arr.rate ?? 0;
        dayType = ' · Weekend';
      }

      // Chargeable cancellation: adjust what's billed by the chosen charge type.
      let cancelNote = '';
      if (s.status === 'CANCELLED') {
        const type = s.cancelChargeType || 'FULL';
        if (type === 'CUSTOM') {
          // The office entered ONE amount for the visit, so on a house it is
          // split across the residents being billed rather than charged in
          // full to each — otherwise a three-resident house bills it treble.
          quantity = 1;
          unitRate = money((s.cancelChargeAmount ?? 0) / Math.max(1, billable.length));
          dayType = '';
          cancelNote = billable.length > 1 ? ' · Cancelled (charge, split)' : ' · Cancelled (charge)';
        } else if (type === 'PERCENT') {
          const pct = s.cancelChargePercent ?? 0;
          quantity = money(quantity * (pct / 100));
          cancelNote = ` · Cancelled (${pct}%)`;
        } else {
          cancelNote = ' · Cancelled (full charge)';
        }
      }

      const amount = money(quantity * unitRate);
      const name = `${client.firstName} ${client.lastName}`.trim() || 'Service user';
      // How many funded places this person had on the visit: the cover figure
      // on a 1:1, the count of their own slots on a house.
      const places = s.siteId ? carersForResident(s, client.id).length : (s.cover || 1);
      const cov = places > 1 ? ` (×${places} carers)` : '';
      const where = s.site?.name ? ` · ${s.site.name}` : '';
      const shareNote = share < 100 ? ` · ${share}% share` : '';
      return {
        funderId,
        serviceUserId: client.id,
        sourceShiftId: s.id,
        date: s.date,
        description: `${dateStr} · ${s.visitName || 'Visit'}${where} · ${name}${cov}${dayType}${shareNote}${cancelNote}`,
        quantity,
        unitRate,
        amount,
      };
    });
  });

  // Visits matched but nobody on them is funded by this funder. Shouldn't be
  // reachable, but an empty invoice going out to a council is a bad enough
  // failure to be worth refusing explicitly rather than trusting it can't.
  if (lines.length === 0) {
    return res.status(400).json({ error: 'No unbilled scheduled visits in that period for this funder.' });
  }

  const subtotal = money(lines.reduce((sum, l) => sum + l.amount, 0));
  const vat = funder.vatExempt ? 0 : money(subtotal * VAT_RATE);
  const total = money(subtotal + vat);

  const invoice = await prisma.invoice.create({
    data: {
      funderId,
      periodStart: start,
      periodEnd: end,
      status: 'DRAFT',
      subtotal,
      vat,
      total,
      poNumber: funder.poReference || null,
      // Nested creates aren't auto-scoped by the tenant extension, so stamp
      // each line with the current company explicitly.
      lines: { create: lines.map((l) => ({ ...l, companyId: req.user!.companyId })) },
    },
    include: { funder: true, lines: { include: lineInclude, orderBy: { date: 'asc' } } },
  });
  await logAudit(req, 'INVOICE_GENERATED', funder.name, `£${total.toFixed(2)} · ${periodStart} to ${periodEnd}`);
  res.status(201).json(invoice);
}

export async function updateInvoice(req: AuthRequest, res: Response) {
  const { status, notes, poNumber } = req.body;
  const invoice = await prisma.invoice.findUnique({ where: { id: req.params.id }, include: { funder: true } });
  if (!invoice) return res.status(404).json({ error: 'Invoice not found' });

  const data: Record<string, unknown> = {};
  if (notes !== undefined) data.notes = notes || null;
  if (poNumber !== undefined) data.poNumber = poNumber || null;

  if (status !== undefined) {
    if (!['DRAFT', 'SENT', 'PAID', 'VOID'].includes(status)) {
      return res.status(400).json({ error: 'Invalid status' });
    }
    data.status = status;
    // First time it's marked Sent: assign a number + issue/due dates.
    if (status === 'SENT' && !invoice.number) {
      const n = await prisma.invoice.count({ where: { number: { not: null } } });
      data.number = `INV-${String(n + 1).padStart(4, '0')}`;
      const issue = new Date();
      data.issueDate = issue;
      data.dueDate = new Date(issue.getTime() + (invoice.funder.paymentTermsDays || 30) * 86400000);
    }
    // Voiding releases its billed visits so they can be re-invoiced later.
    if (status === 'VOID') {
      await prisma.invoiceLine.updateMany({ where: { invoiceId: invoice.id }, data: { sourceShiftId: null } });
    }
  }

  const updated = await prisma.invoice.update({
    where: { id: req.params.id },
    data,
    include: { funder: true, lines: { include: lineInclude, orderBy: { date: 'asc' } } },
  });
  const label = updated.number || `${updated.funder.name} draft`;
  if (status !== undefined && status !== invoice.status) {
    await logAudit(req, 'INVOICE_STATUS_CHANGED', label, `${invoice.status} → ${status}`);
  } else if (Object.keys(data).length > 0) {
    await logAudit(req, 'INVOICE_UPDATED', label, `changed: ${Object.keys(data).join(', ')}`);
  }
  res.json(updated);
}

export async function deleteInvoice(req: AuthRequest, res: Response) {
  const invoice = await prisma.invoice.findUnique({ where: { id: req.params.id }, include: { funder: { select: { name: true } } } });
  if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
  if (invoice.status !== 'DRAFT' && invoice.status !== 'VOID') {
    return res.status(409).json({ error: 'Only draft or void invoices can be deleted. Void a sent invoice first.' });
  }
  // Cascade removes the lines, which frees their source visits for re-billing.
  await prisma.invoice.delete({ where: { id: req.params.id } });
  await logAudit(req, 'INVOICE_DELETED', invoice.number || `${invoice.funder?.name ?? ''} draft`, `£${invoice.total.toFixed(2)}`);
  res.json({ message: 'Invoice deleted' });
}
