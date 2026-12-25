import crypto from 'crypto';
import type { ServerDatabaseState } from './serverStore.ts';

export type HeavyReportJobType =
  | 'inventory_valuation'
  | 'kardex_ledger'
  | 'stock_movements'
  | 'audit_export';

export type ReportJobStatus = 'queued' | 'processing' | 'completed' | 'failed';

export interface ReportJobRequest {
  type: HeavyReportJobType;
  warehouseId?: string;
  itemId?: string;
  dateFrom?: string;
  dateTo?: string;
}

export interface ReportJobPublicView {
  id: string;
  type: HeavyReportJobType;
  status: ReportJobStatus;
  progress: number;
  totalRows: number;
  processedRows: number;
  fileName: string;
  createdAt: string;
  completedAt?: string;
  error?: string;
}

interface InternalReportJob extends ReportJobPublicView {
  ownerUserId: string;
  ownerRole: string;
  canViewPrices: boolean;
  filters: Omit<ReportJobRequest, 'type'>;
  createdMs: number;
  csvBuffer?: Buffer;
}

const MAX_RETAINED_JOBS = 60;
const JOB_TTL_MS = 20 * 60 * 1000; // 20 minutes
const MAX_ACTIVE_JOBS_PER_USER = 2;
const CHUNK_SIZE = 250;

/**
 * Neutralizes CSV/Excel formula injection (OWASP CSV Injection mitigation)
 * and safely escapes quotes/commas/newlines for RFC 4180 Excel compatibility.
 */
function csvCell(raw: unknown): string {
  let str = raw === null || raw === undefined ? '' : String(raw);
  str = str.replace(/\r\n/g, ' ').replace(/[\r\n]/g, ' ');
  if (/^[=+\-@\t]/.test(str)) {
    str = `'${str}`;
  }
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

class NonBlockingReportJobQueue {
  private jobs = new Map<string, InternalReportJob>();

  private pruneExpired(): void {
    const now = Date.now();
    for (const [id, job] of this.jobs.entries()) {
      if (now - job.createdMs > JOB_TTL_MS) {
        this.jobs.delete(id);
      }
    }
    if (this.jobs.size > MAX_RETAINED_JOBS) {
      const sorted = Array.from(this.jobs.values()).sort((a, b) => a.createdMs - b.createdMs);
      const excess = this.jobs.size - MAX_RETAINED_JOBS;
      for (let i = 0; i < excess; i++) {
        this.jobs.delete(sorted[i].id);
      }
    }
  }

  private toPublicView(job: InternalReportJob): ReportJobPublicView {
    return {
      id: job.id,
      type: job.type,
      status: job.status,
      progress: job.progress,
      totalRows: job.totalRows,
      processedRows: job.processedRows,
      fileName: job.fileName,
      createdAt: job.createdAt,
      completedAt: job.completedAt,
      error: job.error,
    };
  }

  public enqueue(
    request: ReportJobRequest,
    user: { id: string; role: string; canViewPrices?: boolean },
    stateSnapshot: ServerDatabaseState
  ): { job?: ReportJobPublicView; error?: string; statusCode?: number } {
    this.pruneExpired();

    let activeForUser = 0;
    for (const existing of this.jobs.values()) {
      if (
        existing.ownerUserId === user.id &&
        (existing.status === 'queued' || existing.status === 'processing')
      ) {
        activeForUser++;
      }
    }
    if (activeForUser >= MAX_ACTIVE_JOBS_PER_USER) {
      return {
        error: 'حداکثر ۲ گزارش همزمان در صف پردازش برای هر کاربر مجاز است. لطفاً تا پایان گزارش قبلی صبر کنید.',
        statusCode: 429,
      };
    }

    const id = `rpt_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const fileName = `anbarmeh_${request.type}_${stamp}.csv`;

    const job: InternalReportJob = {
      id,
      type: request.type,
      status: 'queued',
      progress: 0,
      totalRows: 0,
      processedRows: 0,
      fileName,
      createdAt: new Date().toISOString(),
      createdMs: Date.now(),
      ownerUserId: String(user.id),
      ownerRole: String(user.role),
      canViewPrices: user.role === 'SystemAdmin' || user.canViewPrices !== false,
      filters: {
        warehouseId: request.warehouseId?.trim() || undefined,
        itemId: request.itemId?.trim() || undefined,
        dateFrom: request.dateFrom?.trim() || undefined,
        dateTo: request.dateTo?.trim() || undefined,
      },
    };

    this.jobs.set(id, job);

    // Run asynchronously via time-sliced setImmediate chunks so main HTTP thread stays 100% responsive
    setImmediate(() => {
      void this.processJob(job, stateSnapshot);
    });

    return { job: this.toPublicView(job) };
  }

  public listJobsForUser(user: { id: string; role: string }): ReportJobPublicView[] {
    this.pruneExpired();
    const isAdmin = user.role === 'SystemAdmin';
    const result: InternalReportJob[] = [];
    for (const job of this.jobs.values()) {
      if (isAdmin || job.ownerUserId === String(user.id)) {
        result.push(job);
      }
    }
    result.sort((a, b) => b.createdMs - a.createdMs);
    return result.slice(0, 20).map((j) => this.toPublicView(j));
  }

  public getJobForUser(
    jobId: string,
    user: { id: string; role: string }
  ): { job?: ReportJobPublicView; forbidden?: boolean; notFound?: boolean } {
    this.pruneExpired();
    const job = this.jobs.get(jobId);
    if (!job) return { notFound: true };
    if (user.role !== 'SystemAdmin' && job.ownerUserId !== String(user.id)) {
      return { forbidden: true };
    }
    return { job: this.toPublicView(job) };
  }

  public getCompletedBufferForUser(
    jobId: string,
    user: { id: string; role: string }
  ): { buffer?: Buffer; fileName?: string; forbidden?: boolean; notFound?: boolean; notReady?: boolean } {
    this.pruneExpired();
    const job = this.jobs.get(jobId);
    if (!job) return { notFound: true };
    if (user.role !== 'SystemAdmin' && job.ownerUserId !== String(user.id)) {
      return { forbidden: true };
    }
    if (job.status !== 'completed' || !job.csvBuffer) {
      return { notReady: true };
    }
    return { buffer: job.csvBuffer, fileName: job.fileName };
  }

  private async processJob(job: InternalReportJob, state: ServerDatabaseState): Promise<void> {
    job.status = 'processing';
    try {
      const lines: string[] = [];
      const itemById = new Map((state.items || []).map((i) => [i.id, i]));
      const whById = new Map((state.warehouses || []).map((w) => [w.id, w]));

      if (job.type === 'inventory_valuation') {
        const headers = job.canViewPrices
          ? ['کد کالا', 'بارکد', 'نام کالا', 'واحد', 'انبار', 'موجودی فعلی', 'حداقل موجودی', 'فی واحد', 'ارزش کل']
          : ['کد کالا', 'بارکد', 'نام کالا', 'واحد', 'انبار', 'موجودی فعلی', 'حداقل موجودی'];
        lines.push(headers.map(csvCell).join(','));

        const rows = (state.inventory || []).filter((inv) => {
          if (job.filters.warehouseId && inv.warehouseId !== job.filters.warehouseId) return false;
          if (job.filters.itemId && inv.itemId !== job.filters.itemId) return false;
          return true;
        });
        job.totalRows = rows.length;

        for (let i = 0; i < rows.length; i++) {
          const inv = rows[i];
          const item = itemById.get(inv.itemId);
          const wh = whById.get(inv.warehouseId);
          const qty = Number(inv.quantity || 0);
          const price = Number((item as any)?.unitPrice ?? (item as any)?.price ?? 0) || 0;
          const cells = job.canViewPrices
            ? [
                item?.code || inv.itemId,
                item?.barcode || '',
                item?.name || 'نامشخص',
                item?.unit || '',
                wh?.name || inv.warehouseId,
                qty,
                item?.minStock ?? 0,
                price,
                qty * price,
              ]
            : [
                item?.code || inv.itemId,
                item?.barcode || '',
                item?.name || 'نامشخص',
                item?.unit || '',
                wh?.name || inv.warehouseId,
                qty,
                item?.minStock ?? 0,
              ];
          lines.push(cells.map(csvCell).join(','));
          job.processedRows = i + 1;
          if (i > 0 && i % CHUNK_SIZE === 0) {
            job.progress = Math.min(99, Math.round((job.processedRows / Math.max(1, job.totalRows)) * 100));
            await yieldToEventLoop();
          }
        }
      } else if (job.type === 'kardex_ledger' || job.type === 'stock_movements') {
        const headers = job.canViewPrices
          ? ['نوع سند', 'شماره سند', 'تاریخ', 'انبار', 'کد کالا', 'نام کالا', 'تعداد وارده', 'تعداد صادره', 'فی واحد', 'جمع مبلغ', 'وضعیت', 'توضیحات']
          : ['نوع سند', 'شماره سند', 'تاریخ', 'انبار', 'کد کالا', 'نام کالا', 'تعداد وارده', 'تعداد صادره', 'وضعیت', 'توضیحات'];
        lines.push(headers.map(csvCell).join(','));

        type FlatLine = {
          dir: 'ورود' | 'خروج';
          docNumber: string;
          date: string;
          warehouseId: string;
          itemId: string;
          qty: number;
          unitPrice: number;
          status: string;
          desc: string;
        };
        const flat: FlatLine[] = [];

        for (const doc of state.stockInDocs || []) {
          if (job.filters.warehouseId && doc.warehouseId !== job.filters.warehouseId) continue;
          if (job.filters.dateFrom && String(doc.date || '') < job.filters.dateFrom) continue;
          if (job.filters.dateTo && String(doc.date || '') > job.filters.dateTo) continue;
          for (const line of doc.items || []) {
            if (job.filters.itemId && line.itemId !== job.filters.itemId) continue;
            flat.push({
              dir: 'ورود',
              docNumber: doc.docNumber || doc.id,
              date: doc.date || '',
              warehouseId: doc.warehouseId || '',
              itemId: line.itemId,
              qty: Number(line.quantity || 0),
              unitPrice: Number(line.unitPrice || 0),
              status: String(doc.status || ''),
              desc: String(doc.notes || doc.supplier || ''),
            });
          }
        }
        for (const doc of state.stockOutDocs || []) {
          if (job.filters.warehouseId && doc.warehouseId !== job.filters.warehouseId) continue;
          if (job.filters.dateFrom && String(doc.date || '') < job.filters.dateFrom) continue;
          if (job.filters.dateTo && String(doc.date || '') > job.filters.dateTo) continue;
          for (const line of doc.items || []) {
            if (job.filters.itemId && line.itemId !== job.filters.itemId) continue;
            flat.push({
              dir: 'خروج',
              docNumber: doc.docNumber || doc.id,
              date: doc.date || '',
              warehouseId: doc.warehouseId || '',
              itemId: line.itemId,
              qty: Number(line.quantity || 0),
              unitPrice: Number(line.unitPrice || 0),
              status: String(doc.status || ''),
              desc: String(doc.notes || doc.recipient || ''),
            });
          }
        }

        flat.sort((a, b) => a.date.localeCompare(b.date) || a.docNumber.localeCompare(b.docNumber));
        job.totalRows = flat.length;

        for (let i = 0; i < flat.length; i++) {
          const row = flat[i];
          const item = itemById.get(row.itemId);
          const wh = whById.get(row.warehouseId);
          const inQty = row.dir === 'ورود' ? row.qty : 0;
          const outQty = row.dir === 'خروج' ? row.qty : 0;
          const price = row.unitPrice || Number((item as any)?.unitPrice ?? (item as any)?.price ?? 0) || 0;
          const cells = job.canViewPrices
            ? [
                row.dir,
                row.docNumber,
                row.date,
                wh?.name || row.warehouseId,
                item?.code || row.itemId,
                item?.name || 'نامشخص',
                inQty,
                outQty,
                price,
                row.qty * price,
                row.status,
                row.desc,
              ]
            : [
                row.dir,
                row.docNumber,
                row.date,
                wh?.name || row.warehouseId,
                item?.code || row.itemId,
                item?.name || 'نامشخص',
                inQty,
                outQty,
                row.status,
                row.desc,
              ];
          lines.push(cells.map(csvCell).join(','));
          job.processedRows = i + 1;
          if (i > 0 && i % CHUNK_SIZE === 0) {
            job.progress = Math.min(99, Math.round((job.processedRows / Math.max(1, job.totalRows)) * 100));
            await yieldToEventLoop();
          }
        }
      } else if (job.type === 'audit_export') {
        const headers = ['شناسه', 'تاریخ و زمان', 'کاربر', 'نقش', 'عملیات', 'بخش', 'جزئیات'];
        lines.push(headers.map(csvCell).join(','));
        const logs = state.auditLogs || [];
        job.totalRows = logs.length;

        for (let i = 0; i < logs.length; i++) {
          const log = logs[i];
          lines.push(
            [
              log.id,
              log.timestamp,
              log.userName,
              log.role,
              log.action,
              log.targetEntity || 'System',
              log.details,
            ]
              .map(csvCell)
              .join(',')
          );
          job.processedRows = i + 1;
          if (i > 0 && i % CHUNK_SIZE === 0) {
            job.progress = Math.min(99, Math.round((job.processedRows / Math.max(1, job.totalRows)) * 100));
            await yieldToEventLoop();
          }
        }
      }

      // Prepend UTF-8 BOM so Microsoft Excel renders Persian text cleanly without mojibake
      const csvContent = '\uFEFF' + lines.join('\r\n');
      job.csvBuffer = Buffer.from(csvContent, 'utf-8');
      job.progress = 100;
      job.status = 'completed';
      job.completedAt = new Date().toISOString();
    } catch (err: any) {
      job.status = 'failed';
      job.error = err?.message || 'خطا در تولید گزارش پس‌زمینه';
      job.completedAt = new Date().toISOString();
    }
  }
}

export const reportJobQueue = new NonBlockingReportJobQueue();
