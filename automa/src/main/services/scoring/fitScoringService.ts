import type { FitScoreFactor, FitScoreResult, JobRecord, Profile } from '../../../shared/types';

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 2);
}

function jobText(job: JobRecord): string {
  const description =
    job.rawJson && typeof job.rawJson === 'object'
      ? String((job.rawJson.description as string | undefined) ?? '')
      : '';
  return `${job.title} ${job.company} ${job.location ?? ''} ${description}`;
}

function yearsFromProfile(profile: Profile): number {
  const text = `${profile.professional.summary} ${profile.professional.currentTitle}`;
  const match = text.match(/\b([0-4]?\d)\+?\s*(years|yrs|year)\b/i);
  if (!match) {
    return 3;
  }

  const years = Number.parseInt(match[1], 10);
  return Number.isFinite(years) ? clamp(years, 0, 40) : 3;
}

function inferSeniorityLevel(text: string): number {
  const normalized = text.toLowerCase();
  if (/principal|staff|architect/.test(normalized)) {
    return 5;
  }
  if (/senior|sr\.?\b/.test(normalized)) {
    return 4;
  }
  if (/mid|ii\b|intermediate/.test(normalized)) {
    return 3;
  }
  if (/junior|jr\.?\b|entry|associate|new grad/.test(normalized)) {
    return 2;
  }
  return 3;
}

function scoreSkills(job: JobRecord, profile: Profile): FitScoreFactor {
  const tokens = new Set(tokenize(jobText(job)));
  const skills = profile.professional.skills.map((skill) => skill.toLowerCase());
  if (skills.length === 0) {
    return {
      name: 'skills',
      score: 4.5,
      reason: 'No profile skills set; using neutral skill score.'
    };
  }

  const matched = skills.filter((skill) => tokens.has(skill) || Array.from(tokens).some((t) => t.includes(skill)));
  const ratio = matched.length / skills.length;
  const score = clamp(2 + ratio * 8, 0, 10);

  return {
    name: 'skills',
    score,
    reason:
      matched.length > 0
        ? `Matched skills: ${matched.slice(0, 5).join(', ')}.`
        : 'No explicit skill overlap found in title/description metadata.'
  };
}

function scoreExperience(job: JobRecord, profile: Profile): FitScoreFactor {
  const years = yearsFromProfile(profile);
  const text = jobText(job).toLowerCase();
  const requiredYearsMatch = text.match(/(\d{1,2})\+?\s*(years|yrs|year)/);
  const requiredYears = requiredYearsMatch ? Number.parseInt(requiredYearsMatch[1], 10) : 3;
  const delta = years - requiredYears;
  const score = clamp(7 + delta * 0.9, 0, 10);

  return {
    name: 'experience',
    score,
    reason: `Estimated experience ${years}y vs inferred requirement ${requiredYears}y.`
  };
}

function scoreLocation(job: JobRecord, profile: Profile): FitScoreFactor {
  const jobLocation = (job.location || '').toLowerCase();
  const preferred = profile.preferences.preferredLocations.map((item) => item.toLowerCase());
  const remotePref = profile.preferences.remotePreference;

  if (!jobLocation) {
    return {
      name: 'location',
      score: 6,
      reason: 'Job location missing; using neutral location score.'
    };
  }

  if (/remote/.test(jobLocation) && (remotePref === 'remote' || remotePref === 'any')) {
    return {
      name: 'location',
      score: 9,
      reason: 'Remote job aligns with candidate remote preference.'
    };
  }

  const preferredMatch = preferred.some((item) => item && jobLocation.includes(item));
  if (preferredMatch) {
    return {
      name: 'location',
      score: 8.5,
      reason: 'Job location matches preferred locations.'
    };
  }

  const score = remotePref === 'onsite' ? 6.5 : 5.5;
  return {
    name: 'location',
    score,
    reason: 'Location does not strongly match preferred locations.'
  };
}

function scoreSeniority(job: JobRecord, profile: Profile): FitScoreFactor {
  const jobLevel = inferSeniorityLevel(job.title);
  const profileLevel = inferSeniorityLevel(profile.professional.currentTitle || profile.professional.summary);
  const delta = Math.abs(jobLevel - profileLevel);
  const score = clamp(10 - delta * 2.5, 0, 10);

  return {
    name: 'seniority',
    score,
    reason: `Job level ${jobLevel} vs profile level ${profileLevel}.`
  };
}

export function scoreJobFit(job: JobRecord, profile: Profile): FitScoreResult {
  const skills = scoreSkills(job, profile);
  const experience = scoreExperience(job, profile);
  const location = scoreLocation(job, profile);
  const seniority = scoreSeniority(job, profile);

  const weighted =
    skills.score * 0.4 +
    experience.score * 0.25 +
    location.score * 0.2 +
    seniority.score * 0.15;

  const score = Math.round(clamp(weighted, 0, 10) * 10) / 10;
  const reasons = [skills.reason, experience.reason, location.reason, seniority.reason];

  return {
    score,
    reasons,
    factors: [skills, experience, location, seniority]
  };
}
