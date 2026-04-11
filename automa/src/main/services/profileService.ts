import { app } from 'electron';
import { Prisma } from '@prisma/client';
import { copyFile, mkdir } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { prisma } from '../db/client';
import { parseResumeFile } from '../profile/resumeParser';
import type {
  AddResumeResult,
  Profile,
  ProfilePatch,
  ProfileResumeSuggestion,
  ResumeDocument
} from '../../shared/types';

export const DEFAULT_PROFILE_ID = 'default-profile';

function toJsonValue<T>(value: T): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function sanitizeFileComponent(value: string): string {
  return value.replace(/[^a-zA-Z0-9-_]/g, '_');
}

function generateResumeId(): string {
  return `resume-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function createDefaultProfile(id = DEFAULT_PROFILE_ID): Profile {
  return {
    id,
    personal: {
      fullName: '',
      preferredName: '',
      namePronunciation: '',
      email: '',
      phone: '',
      location: '',
      linkedinUrl: '',
      githubUrl: '',
      portfolioUrl: ''
    },
    professional: {
      currentTitle: '',
      summary: '',
      skills: [],
      currentCompany: '',
      languages: [],
      graduationYear: '2027'
    },
    education: [
      {
        institution: 'San Diego State University',
        degree: "Bachelor's Degree in Computer Science",
        year: '2027'
      }
    ],
    demographics: {
      gender: 'Male',
      hispanicLatino: 'No',
      veteranStatus: 'I am not a protected veteran',
      disabilityStatus: 'No, I do not have a disability'
    },
    preferences: {
      targetRoles: [],
      preferredLocations: [],
      willingToRelocate: true,
      remotePreference: 'any',
      workAuthorization: '',
      workAuthorizationByCountry: []
    },
    documents: {
      baseResumes: [],
      transcriptPath: 'examples/fixtures/transcript-placeholder.txt'
    },
    workday: {
      allowAutoLoginWorkday: false,
      allowAccountCreationWorkday: false,
      email: '',
      password: ''
    }
  };
}

function deepMerge<T>(base: T, patch: ProfilePatch): T {
  if (!patch || typeof patch !== 'object') {
    return base;
  }

  const result: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) {
      continue;
    }

    const currentValue = result[key];
    if (
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      currentValue &&
      typeof currentValue === 'object' &&
      !Array.isArray(currentValue)
    ) {
      result[key] = deepMerge(
        currentValue as Record<string, unknown>,
        value as ProfilePatch
      ) as unknown;
    } else {
      result[key] = value;
    }
  }

  return result as T;
}

function applySuggestions(profile: Profile, suggestions: ProfileResumeSuggestion): Profile {
  const next = structuredClone(profile);

  if (!next.personal.fullName && suggestions.personal.fullName) {
    next.personal.fullName = suggestions.personal.fullName;
  }
  if (!next.personal.email && suggestions.personal.email) {
    next.personal.email = suggestions.personal.email;
  }
  if (!next.personal.phone && suggestions.personal.phone) {
    next.personal.phone = suggestions.personal.phone;
  }
  if (!next.personal.linkedinUrl && suggestions.personal.linkedinUrl) {
    next.personal.linkedinUrl = suggestions.personal.linkedinUrl;
  }
  if (!next.personal.githubUrl && suggestions.personal.githubUrl) {
    next.personal.githubUrl = suggestions.personal.githubUrl;
  }
  if (next.professional.skills.length === 0 && suggestions.professional.skills?.length) {
    next.professional.skills = suggestions.professional.skills;
  }

  return next;
}

function parseProfileJson(value: unknown): Profile {
  const candidate = (value as Profile | null) ?? null;
  if (!candidate || typeof candidate !== 'object' || !candidate.personal || !candidate.documents) {
    return createDefaultProfile();
  }

  return {
    ...createDefaultProfile(candidate.id ?? DEFAULT_PROFILE_ID),
    ...candidate,
    personal: {
      ...createDefaultProfile().personal,
      ...(candidate.personal ?? {})
    },
    professional: {
      ...createDefaultProfile().professional,
      ...(candidate.professional ?? {})
    },
    demographics: {
      ...createDefaultProfile().demographics,
      ...(candidate.demographics ?? {})
    },
    preferences: {
      ...createDefaultProfile().preferences,
      ...(candidate.preferences ?? {})
    },
    documents: {
      baseResumes: candidate.documents?.baseResumes ?? [],
      transcriptPath:
        typeof candidate.documents?.transcriptPath === 'string' &&
        candidate.documents.transcriptPath.trim().length > 0
          ? candidate.documents.transcriptPath
          : createDefaultProfile().documents.transcriptPath
    },
    workday: {
      ...createDefaultProfile().workday,
      ...(candidate.workday ?? {})
    },
    education: candidate.education ?? []
  };
}

async function upsertProfileRecord(profile: Profile): Promise<Profile> {
  const saved = await prisma.profile.upsert({
    where: { id: profile.id },
    update: {
      profileJson: toJsonValue(profile)
    },
    create: {
      id: profile.id,
      profileJson: toJsonValue(profile)
    }
  });

  return {
    ...parseProfileJson(saved.profileJson),
    createdAt: saved.createdAt.toISOString(),
    updatedAt: saved.updatedAt.toISOString()
  };
}

async function ensureProfileRecord(profileId = DEFAULT_PROFILE_ID): Promise<Profile> {
  const existing = await prisma.profile.findUnique({
    where: { id: profileId }
  });

  if (!existing) {
    return upsertProfileRecord(createDefaultProfile(profileId));
  }

  return {
    ...parseProfileJson(existing.profileJson),
    createdAt: existing.createdAt.toISOString(),
    updatedAt: existing.updatedAt.toISOString()
  };
}

export async function getProfile(profileId = DEFAULT_PROFILE_ID): Promise<Profile> {
  return ensureProfileRecord(profileId);
}

export async function saveProfile(profile: Profile): Promise<Profile> {
  return upsertProfileRecord({
    ...createDefaultProfile(profile.id || DEFAULT_PROFILE_ID),
    ...profile
  });
}

export async function updateProfile(partial: ProfilePatch): Promise<Profile> {
  const current = await ensureProfileRecord(DEFAULT_PROFILE_ID);
  const merged = deepMerge(current, partial);
  return saveProfile(merged);
}

export async function addResume(
  filePath: string,
  label?: string,
  archetype?: string
): Promise<AddResumeResult> {
  const current = await ensureProfileRecord(DEFAULT_PROFILE_ID);

  const extension = extname(filePath).toLowerCase();
  const originalName = basename(filePath);
  const normalizedBaseName = sanitizeFileComponent(originalName.replace(extension, ''));
  const storedName = `${Date.now()}-${normalizedBaseName}${extension}`;

  const resumesDir = join(app.getPath('userData'), 'resumes');
  await mkdir(resumesDir, { recursive: true });
  const destinationPath = join(resumesDir, storedName);
  await copyFile(filePath, destinationPath);

  const parsed = await parseResumeFile(destinationPath);

  const resume: ResumeDocument = {
    id: generateResumeId(),
    label: label?.trim() || originalName.replace(extension, ''),
    archetype: archetype?.trim() || undefined,
    originalPath: filePath,
    storedPath: destinationPath,
    fileName: originalName,
    extension,
    uploadedAt: new Date().toISOString(),
    extractedTextChars: parsed.text.length
  };

  const nextProfile = applySuggestions(
    {
      ...current,
      documents: {
        baseResumes: [...current.documents.baseResumes, resume]
      }
    },
    parsed.suggestions
  );

  const profile = await saveProfile(nextProfile);
  return {
    profile,
    resume,
    suggestions: parsed.suggestions,
    parser: {
      source: parsed.source,
      extractedChars: parsed.text.length
    }
  };
}
