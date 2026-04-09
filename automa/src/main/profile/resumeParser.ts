import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import mammoth from 'mammoth';
import pdfParse from 'pdf-parse';
import type { ProfileResumeSuggestion } from '../../shared/types';

const COMMON_HEADINGS = new Set([
  'summary',
  'experience',
  'professional experience',
  'work experience',
  'education',
  'skills',
  'projects',
  'certifications'
]);

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function normalizeHeading(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9 ]/g, '').trim();
}

function extractSkills(text: string): string[] {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const skillsLineIndex = lines.findIndex((line) => normalizeHeading(line) === 'skills');
  if (skillsLineIndex < 0) {
    return [];
  }

  const candidateLines = lines.slice(skillsLineIndex + 1, skillsLineIndex + 4);
  const rawSkills = candidateLines
    .flatMap((line) => line.split(/[,|/]/g))
    .map((token) => token.trim())
    .filter((token) => token.length > 1 && token.length < 40);

  return unique(rawSkills).slice(0, 20);
}

function extractSuggestions(text: string): ProfileResumeSuggestion {
  const emails = unique((text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? []).map((v) => v.trim()));
  const phones = unique(
    (text.match(/(?:\+?\d[\d().\-\s]{8,}\d)/g) ?? [])
      .map((v) => v.trim())
      .filter((v) => v.replace(/\D/g, '').length >= 10)
  );
  const linkedin =
    text.match(/https?:\/\/(?:www\.)?linkedin\.com\/[^\s)]+/i)?.[0]?.trim() ??
    text.match(/linkedin\.com\/[^\s)]+/i)?.[0]?.trim() ??
    '';
  const github =
    text.match(/https?:\/\/(?:www\.)?github\.com\/[^\s)]+/i)?.[0]?.trim() ??
    text.match(/github\.com\/[^\s)]+/i)?.[0]?.trim() ??
    '';

  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const headings = unique(
    lines
      .filter((line) => line.length < 45)
      .filter((line) => {
        const normalized = normalizeHeading(line);
        if (COMMON_HEADINGS.has(normalized)) {
          return true;
        }
        const upperRatio =
          line.replace(/[^A-Z]/g, '').length / Math.max(1, line.replace(/[^A-Za-z]/g, '').length);
        return upperRatio > 0.75 && line.replace(/[^A-Za-z]/g, '').length > 3;
      })
  );

  const possibleName =
    lines.find(
      (line) =>
        line.length > 3 &&
        line.length < 60 &&
        !line.includes('@') &&
        !/\d{2,}/.test(line) &&
        line.split(/\s+/).length >= 2 &&
        line.split(/\s+/).length <= 4
    ) ?? '';

  return {
    personal: {
      fullName: possibleName,
      email: emails[0] ?? '',
      phone: phones[0] ?? '',
      linkedinUrl: linkedin,
      githubUrl: github
    },
    professional: {
      skills: extractSkills(text)
    },
    headings
  };
}

export async function parseResumeFile(filePath: string): Promise<{
  text: string;
  source: 'pdf' | 'docx' | 'text' | 'fallback';
  suggestions: ProfileResumeSuggestion;
}> {
  const extension = extname(filePath).toLowerCase();

  try {
    if (extension === '.pdf') {
      const fileBuffer = await readFile(filePath);
      const parsed = await pdfParse(fileBuffer);
      const text = parsed.text ?? '';
      return {
        text,
        source: 'pdf',
        suggestions: extractSuggestions(text)
      };
    }

    if (extension === '.docx') {
      const parsed = await mammoth.extractRawText({ path: filePath });
      const text = parsed.value ?? '';
      return {
        text,
        source: 'docx',
        suggestions: extractSuggestions(text)
      };
    }

    if (extension === '.txt' || extension === '.md') {
      const text = await readFile(filePath, 'utf-8');
      return {
        text,
        source: 'text',
        suggestions: extractSuggestions(text)
      };
    }

    const fallbackText = await readFile(filePath, 'utf-8');
    return {
      text: fallbackText,
      source: 'fallback',
      suggestions: extractSuggestions(fallbackText)
    };
  } catch {
    return {
      text: '',
      source: 'fallback',
      suggestions: {
        personal: {},
        professional: {},
        headings: []
      }
    };
  }
}

