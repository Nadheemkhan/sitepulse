import 'dotenv/config';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Request, type Response } from 'express';
import cors from 'cors';
import { runFullAudit } from './orchestrator.js';
import { renderJsonReport } from './reporters/json-reporter.js';
import {
  listSavedReports,
  loadSavedHtmlPath,
  loadSavedReport,
  saveAuditReport,
} from './reporters/storage.js';
import { detectChromeExecutable } from './utils/browser.js';
import { normalizeTargetUrl } from './utils/url.js';
import type { AuditOptions, AuditReport, ProgressEvent } from './types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const REPORTS_DIR = path.resolve(process.env.REPORTS_DIR || './reports');
const PORT = Number(process.env.PORT || 3000);

interface AuditJob {
  jobId: string;
  url: string;
  status: 'running' | 'completed' | 'failed';
  events: ProgressEvent[];
  reportId?: string;
  report?: AuditReport;
  error?: string;
  clients: Set<Response>;
}

const jobs = new Map<string, AuditJob>();

function broadcast(job: AuditJob, eventName: string, payload: unknown) {
  const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of job.clients) {
    try {
      res.write(frame);
    } catch {
      job.clients.delete(res);
    }
  }
}

const app = express();
app.use(cors());
app.use(express.json({ limit: '1mb' }));
app.use(express.static(PUBLIC_DIR));

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    version: '1.0.0',
    integrations: {
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
      geminiModel: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
      waveConfigured: Boolean(process.env.WAVE_API_KEY?.trim()),
      chromePath: detectChromeExecutable() || 'playwright-bundled',
    },
  });
});

app.get('/api/audits', async (_req, res) => {
  try {
    const list = await listSavedReports(REPORTS_DIR);
    res.json({ audits: list });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/audits', (req: Request, res: Response) => {
  try {
    const body = req.body as Partial<AuditOptions> & { url?: string };
    const normalizedUrl = normalizeTargetUrl(String(body.url || ''));

    const jobId = crypto.randomBytes(8).toString('hex');
    const job: AuditJob = {
      jobId,
      url: normalizedUrl,
      status: 'running',
      events: [],
      clients: new Set(),
    };
    jobs.set(jobId, job);

    res.status(202).json({ jobId, url: normalizedUrl, streamUrl: `/api/jobs/${jobId}/stream` });

    const options: AuditOptions = {
      url: normalizedUrl,
      skipLighthouse: Boolean(body.skipLighthouse),
      skipAi: Boolean(body.skipAi),
      skipViewports: Boolean(body.skipViewports),
      skipImages: Boolean(body.skipImages),
      skipLinks: Boolean(body.skipLinks),
      skipSeo: Boolean(body.skipSeo),
      skipAxe: Boolean(body.skipAxe),
      skipWave: Boolean(body.skipWave),
      includeScreenshots: body.includeScreenshots !== false,
      maxLinks: Math.max(1, Math.min(Number(body.maxLinks) || 50, 150)),
      timeoutMs: Math.max(10000, Math.min(Number(body.timeoutMs) || 30000, 90000)),
    };

    // Execute audit asynchronously
    runFullAudit(options, (ev) => {
      job.events.push(ev);
      broadcast(job, 'progress', ev);
    })
      .then(async (report) => {
        await saveAuditReport(report, REPORTS_DIR, 'both');
        job.status = 'completed';
        job.reportId = report.id;
        job.report = report;
        broadcast(job, 'done', { jobId, reportId: report.id, overallScore: report.overallScore, overallGrade: report.overallGrade });
        for (const client of job.clients) client.end();
        job.clients.clear();
        // Clean up large in-memory report after 10 minutes
        setTimeout(() => jobs.delete(jobId), 10 * 60 * 1000).unref();
      })
      .catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        job.status = 'failed';
        job.error = message;
        broadcast(job, 'error', { jobId, message });
        for (const client of job.clients) client.end();
        job.clients.clear();
      });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/jobs/:jobId/stream', (req: Request, res: Response) => {
  const jobId = String(req.params.jobId);
  const job = jobs.get(jobId);
  if (!job) {
    res.status(404).json({ error: 'Job not found' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  // Replay past events so late subscribers see full timeline
  for (const ev of job.events) {
    res.write(`event: progress\ndata: ${JSON.stringify(ev)}\n\n`);
  }

  if (job.status === 'completed') {
    res.write(`event: done\ndata: ${JSON.stringify({ jobId, reportId: job.reportId })}\n\n`);
    res.end();
    return;
  }
  if (job.status === 'failed') {
    res.write(`event: error\ndata: ${JSON.stringify({ jobId, message: job.error })}\n\n`);
    res.end();
    return;
  }

  job.clients.add(res);
  req.on('close', () => {
    job.clients.delete(res);
  });
});

app.get('/api/audits/:id', async (req: Request, res: Response) => {
  const id = String(req.params.id);
  const report = await loadSavedReport(REPORTS_DIR, id);
  if (!report) {
    res.status(404).json({ error: 'Report not found' });
    return;
  }
  res.json(report);
});

app.get('/api/audits/:id/export/json', async (req: Request, res: Response) => {
  const id = String(req.params.id);
  const report = await loadSavedReport(REPORTS_DIR, id);
  if (!report) {
    res.status(404).json({ error: 'Report not found' });
    return;
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${id}.json"`);
  res.send(renderJsonReport(report, true));
});

app.get('/api/audits/:id/export/html', async (req: Request, res: Response) => {
  const id = String(req.params.id);
  const htmlPath = await loadSavedHtmlPath(REPORTS_DIR, id);
  if (!htmlPath) {
    res.status(404).json({ error: 'Report not found' });
    return;
  }
  const download = req.query.download === '1';
  if (download) {
    res.download(htmlPath, `${id}.html`);
  } else {
    res.sendFile(htmlPath);
  }
});

// SPA fallback
app.get('/{*splat}', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`\n  Web Auditor Dashboard running on http://localhost:${PORT}`);
  console.log(`  Reports directory : ${REPORTS_DIR}`);
  console.log(`  Gemini AI         : ${process.env.GEMINI_API_KEY ? 'Enabled' : 'Fallback engine (set GEMINI_API_KEY for live Gemini)'}`);
  console.log(`  WebAIM WAVE API   : ${process.env.WAVE_API_KEY ? 'Enabled' : 'Heuristic fallback (set WAVE_API_KEY for official API)'}\n`);
});
