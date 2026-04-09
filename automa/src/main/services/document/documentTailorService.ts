import { app } from 'electron';
import { chromium } from 'playwright-core';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  GenerateTailoredDocumentInput,
  GenerateTailoredDocumentResult,
  GeneratedDocument,
  JobRecord,
  Profile
} from '../../../shared/types';
import { buildCandidateDossier } from '../../profile/candidateDossier';
import { getJobById, saveGeneratedDocument } from '../pipelineService';
import { getProfile } from '../profileService';
import { complete, getLLMRuntimeConfig } from '../llm/llmProviderAdapter';
import { createAnonymizer } from '../llm/anonymizer';

interface ResumeContent {
  summary: string;
  alignmentBullets: string[];
  skillBullets: string[];
  evidenceBullets: string[];
}

interface CoverLetterContent {
  paragraph1: string;
  paragraph2: string;
  paragraph3: string;
}

interface PdfCapablePage {
  setContent(html: string, options?: { waitUntil?: string }): Promise<void>;
  pdf(options: {
    path: string;
    format: string;
    printBackground?: boolean;
    margin?: {
      top?: string;
      right?: string;
      bottom?: string;
      left?: string;
    };
  }): Promise<Buffer>;
  close(): Promise<void>;
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

function extractJsonBlock(content: string): string {
  const fenced = content.match(/```json\s*([\s\S]*?)```/i);
  if (fenced && fenced[1]) {
    return fenced[1].trim();
  }

  const firstBrace = content.indexOf('{');
  const lastBrace = content.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return content.slice(firstBrace, lastBrace + 1);
  }

  return content.trim();
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function toBullets(items: string[]): string {
  return items
    .filter(Boolean)
    .map((item) => `<li>${escapeHtml(item)}</li>`)
    .join('\n');
}

function fallbackResumeContent(job: JobRecord, profile: Profile): ResumeContent {
  const topSkills = profile.professional.skills.slice(0, 8);
  const targetRole = profile.preferences.targetRoles[0] || profile.professional.currentTitle || 'software engineering';

  return {
    summary:
      profile.professional.summary ||
      `${profile.personal.fullName || 'Candidate'} focuses on ${targetRole} with practical delivery ownership.`,
    alignmentBullets: [
      `Aligned with ${job.title} scope through production software delivery and stakeholder communication.`,
      `Direct motivation for ${job.company}: role fit on impact, ownership, and shipping cadence.`,
      `Prepared to tailor implementation depth based on the team's architecture and domain constraints.`
    ],
    skillBullets:
      topSkills.length > 0
        ? topSkills.map((skill) => `${skill} (applied in production-facing work).`)
        : ['TypeScript and system design fundamentals.', 'Automation and workflow optimization.'],
    evidenceBullets: [
      'Delivered scoped technical outcomes with measurable quality and reliability improvements.',
      'Collaborated cross-functionally and translated ambiguous requirements into executable plans.',
      'Maintained documentation and handoff quality for long-term maintainability.'
    ]
  };
}

function fallbackCoverLetterContent(job: JobRecord, profile: Profile): CoverLetterContent {
  return {
    paragraph1: `I am applying for the ${job.title} role at ${job.company}. My background in ${profile.professional.currentTitle || 'software engineering'} aligns with the role's execution and collaboration expectations.`,
    paragraph2:
      'I have consistently delivered practical outcomes by turning product requirements into maintainable systems, while balancing speed, quality, and stakeholder communication.',
    paragraph3:
      'I would value the opportunity to contribute this operating style to your team and discuss how my experience can support your roadmap priorities.'
  };
}

async function generateResumeContent(job: JobRecord, profile: Profile): Promise<ResumeContent> {
  const dossier = buildCandidateDossier(profile);
  const anonymizer = createAnonymizer(profile);

  const prompt = `Return strict JSON only.\nCreate tailored ATS-safe resume content for this job.\nRules: do not invent skills/experience; only use information present in candidate dossier.\n\nJob:\n${JSON.stringify(
    {
      title: job.title,
      company: job.company,
      location: job.location,
      url: job.url,
      raw: job.rawJson ?? {}
    },
    null,
    2
  )}\n\nCandidate dossier:\n${JSON.stringify(dossier, null, 2)}\n\nJSON schema:\n{\n  "summary": "string",\n  "alignmentBullets": ["string"],\n  "skillBullets": ["string"],\n  "evidenceBullets": ["string"]\n}`;

  const raw = await complete(anonymizer.anonymizeText(prompt), {
    systemPrompt:
      'You generate concise, factual resume content. Return strict JSON and avoid markdown fences.',
    operation: 'document_tailor_generation'
  });

  const parsed = JSON.parse(extractJsonBlock(anonymizer.restoreText(raw))) as ResumeContent;
  return {
    summary: parsed.summary?.trim() || '',
    alignmentBullets: Array.isArray(parsed.alignmentBullets)
      ? parsed.alignmentBullets.map((item) => String(item).trim()).filter(Boolean).slice(0, 6)
      : [],
    skillBullets: Array.isArray(parsed.skillBullets)
      ? parsed.skillBullets.map((item) => String(item).trim()).filter(Boolean).slice(0, 8)
      : [],
    evidenceBullets: Array.isArray(parsed.evidenceBullets)
      ? parsed.evidenceBullets.map((item) => String(item).trim()).filter(Boolean).slice(0, 6)
      : []
  };
}

async function generateCoverLetterContent(job: JobRecord, profile: Profile): Promise<CoverLetterContent> {
  const dossier = buildCandidateDossier(profile);
  const anonymizer = createAnonymizer(profile);

  const prompt = `Return strict JSON only.\nDraft a concise three-paragraph cover letter for this job, factual and ATS-safe.\nDo not invent claims.\n\nJob:\n${JSON.stringify(
    {
      title: job.title,
      company: job.company,
      location: job.location,
      url: job.url
    },
    null,
    2
  )}\n\nCandidate dossier:\n${JSON.stringify(dossier, null, 2)}\n\nJSON schema:\n{\n  "paragraph1": "string",\n  "paragraph2": "string",\n  "paragraph3": "string"\n}`;

  const raw = await complete(anonymizer.anonymizeText(prompt), {
    systemPrompt:
      'You draft concise cover letters using only provided facts. Return strict JSON.',
    operation: 'document_tailor_generation'
  });

  const parsed = JSON.parse(extractJsonBlock(anonymizer.restoreText(raw))) as CoverLetterContent;
  return {
    paragraph1: parsed.paragraph1?.trim() || '',
    paragraph2: parsed.paragraph2?.trim() || '',
    paragraph3: parsed.paragraph3?.trim() || ''
  };
}

async function selfCheckContent(input: {
  job: JobRecord;
  profile: Profile;
  kind: GeneratedDocument['kind'];
  content: ResumeContent | CoverLetterContent;
}): Promise<{ valid: boolean; issues: string[] }> {
  const anonymizer = createAnonymizer(input.profile);
  const prompt = `Return strict JSON only.\nValidate that the generated ${input.kind} content does not fabricate skills or experience beyond candidate dossier.\n\nCandidate dossier:\n${JSON.stringify(
    buildCandidateDossier(input.profile),
    null,
    2
  )}\n\nGenerated content:\n${JSON.stringify(input.content, null, 2)}\n\nJSON schema:\n{\n  "valid": true,\n  "issues": ["string"]\n}`;

  try {
    const raw = await complete(anonymizer.anonymizeText(prompt), {
      systemPrompt:
        'You are a factuality checker. Flag unsupported claims. Return strict JSON only.',
      operation: 'document_tailor_selfcheck'
    });

    const parsed = JSON.parse(extractJsonBlock(anonymizer.restoreText(raw))) as {
      valid?: boolean;
      issues?: string[];
    };

    return {
      valid: Boolean(parsed.valid),
      issues: Array.isArray(parsed.issues)
        ? parsed.issues.map((item) => String(item)).filter(Boolean).slice(0, 8)
        : []
    };
  } catch {
    return {
      valid: false,
      issues: ['Self-check unavailable; switched to deterministic fallback content.']
    };
  }
}

async function loadTemplate(name: string): Promise<string> {
  const path = join(process.cwd(), 'templates', name);
  return readFile(path, 'utf-8');
}

function applyTemplate(template: string, replacements: Record<string, string>): string {
  return Object.entries(replacements).reduce(
    (acc, [token, value]) => acc.replaceAll(`{{${token}}}`, value),
    template
  );
}

async function renderPdf(html: string, outputPdfPath: string): Promise<void> {
  const browser = await chromium.launch({
    headless: true,
    channel: process.env.PLAYWRIGHT_CHANNEL || 'chrome',
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ['--disable-dev-shm-usage']
  });

  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 1800 } });
    const page = (await context.newPage()) as unknown as PdfCapablePage;
    await page.setContent(html, { waitUntil: 'networkidle' });
    await page.pdf({
      path: outputPdfPath,
      format: 'A4',
      printBackground: true,
      margin: {
        top: '12mm',
        right: '10mm',
        bottom: '12mm',
        left: '10mm'
      }
    });
    await page.close();
    await context.close();
  } finally {
    await browser.close();
  }
}

function todayDateString(): string {
  return new Date().toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });
}

export async function generateTailoredDocument(
  input: GenerateTailoredDocumentInput
): Promise<GenerateTailoredDocumentResult> {
  const job = await getJobById(input.jobId);
  if (!job) {
    throw new Error(`Job ${input.jobId} not found.`);
  }

  const profile = await getProfile();
  const runtime = await getLLMRuntimeConfig();
  const baseResume =
    profile.documents.baseResumes.find((resume) => resume.id === input.baseResumeId) ||
    profile.documents.baseResumes[0];

  const generatedDir = join(app.getPath('userData'), 'generated-docs');
  await mkdir(generatedDir, { recursive: true });

  const stamp = `${Date.now()}-${slug(job.company)}-${slug(job.title)}`;
  const kind = input.kind;
  const templateName =
    input.templateName || (kind === 'resume' ? 'resume-ats.html' : 'cover-letter-ats.html');

  const notes: string[] = [];
  let validationStatus: GeneratedDocument['validationStatus'] = 'passed';
  let html = '';

  if (kind === 'resume') {
    let content: ResumeContent;
    try {
      content = await generateResumeContent(job, profile);
      const check = await selfCheckContent({
        job,
        profile,
        kind,
        content
      });

      if (!check.valid || check.issues.length > 0) {
        content = fallbackResumeContent(job, profile);
        validationStatus = 'fallback';
        notes.push(...check.issues);
      }
    } catch (error) {
      content = fallbackResumeContent(job, profile);
      validationStatus = 'fallback';
      notes.push(
        error instanceof Error
          ? `LLM generation unavailable: ${error.message}`
          : 'LLM generation unavailable; deterministic fallback used.'
      );
    }

    const template = await loadTemplate(templateName);
    html = applyTemplate(template, {
      FULL_NAME: escapeHtml(profile.personal.fullName || 'Candidate'),
      CURRENT_TITLE: escapeHtml(profile.professional.currentTitle || 'Software Engineer'),
      EMAIL: escapeHtml(profile.personal.email || 'Not provided'),
      PHONE: escapeHtml(profile.personal.phone || 'Not provided'),
      LOCATION: escapeHtml(profile.personal.location || 'Remote'),
      LINKEDIN: escapeHtml(profile.personal.linkedinUrl || 'Not provided'),
      SUMMARY: escapeHtml(content.summary),
      JOB_TITLE: escapeHtml(job.title),
      JOB_COMPANY: escapeHtml(job.company),
      ALIGNMENT_BULLETS: toBullets(content.alignmentBullets),
      SKILL_BULLETS: toBullets(content.skillBullets),
      EVIDENCE_BULLETS: toBullets(content.evidenceBullets)
    });
  } else {
    let content: CoverLetterContent;
    try {
      content = await generateCoverLetterContent(job, profile);
      const check = await selfCheckContent({
        job,
        profile,
        kind,
        content
      });

      if (!check.valid || check.issues.length > 0) {
        content = fallbackCoverLetterContent(job, profile);
        validationStatus = 'fallback';
        notes.push(...check.issues);
      }
    } catch (error) {
      content = fallbackCoverLetterContent(job, profile);
      validationStatus = 'fallback';
      notes.push(
        error instanceof Error
          ? `LLM generation unavailable: ${error.message}`
          : 'LLM generation unavailable; deterministic fallback used.'
      );
    }

    const template = await loadTemplate(templateName);
    html = applyTemplate(template, {
      FULL_NAME: escapeHtml(profile.personal.fullName || 'Candidate'),
      EMAIL: escapeHtml(profile.personal.email || 'Not provided'),
      PHONE: escapeHtml(profile.personal.phone || 'Not provided'),
      LOCATION: escapeHtml(profile.personal.location || 'Remote'),
      TODAY_DATE: escapeHtml(todayDateString()),
      JOB_COMPANY: escapeHtml(job.company),
      PARAGRAPH_1: escapeHtml(content.paragraph1),
      PARAGRAPH_2: escapeHtml(content.paragraph2),
      PARAGRAPH_3: escapeHtml(content.paragraph3)
    });
  }

  const htmlPath = join(generatedDir, `${stamp}-${kind}.html`);
  const pdfPath = join(generatedDir, `${stamp}-${kind}.pdf`);

  await writeFile(htmlPath, html, 'utf-8');
  await renderPdf(html, pdfPath);

  const saved = await saveGeneratedDocument({
    kind,
    title: `${job.company} ${job.title} (${kind})`,
    templateName,
    profileId: profile.id,
    jobId: job.id,
    baseResumeId: baseResume?.id,
    htmlPath,
    pdfPath,
    provider: runtime.provider,
    model: runtime.model,
    validationStatus,
    metadata: {
      jobTitle: job.title,
      company: job.company,
      score: job.score ?? null,
      evaluationSummary: job.evaluationSummary ?? null
    }
  });

  return {
    document: saved,
    notes: notes.length > 0 ? notes : ['Document generated and validated.']
  };
}
