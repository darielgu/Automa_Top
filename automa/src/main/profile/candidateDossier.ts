import type { CandidateDossier, Profile } from '../../shared/types';

function deriveYearsExperienceHint(profile: Profile): number {
  const text = `${profile.professional.summary} ${profile.professional.currentTitle}`.toLowerCase();
  const match = text.match(/\b([0-4]?\d)\+?\s*(years|yrs|year)\b/i);
  if (!match) {
    return 3;
  }

  const parsed = Number.parseInt(match[1], 10);
  if (!Number.isFinite(parsed)) {
    return 3;
  }
  return Math.max(0, Math.min(40, parsed));
}

export function buildCandidateDossier(profile: Profile): CandidateDossier {
  return {
    fullName: profile.personal.fullName || 'Candidate',
    currentTitle: profile.professional.currentTitle || 'Software Engineer',
    summary: profile.professional.summary || '',
    skills: profile.professional.skills,
    targetRoles: profile.preferences.targetRoles,
    preferredLocations: profile.preferences.preferredLocations,
    remotePreference: profile.preferences.remotePreference,
    workAuthorization: profile.preferences.workAuthorization,
    yearsExperienceHint: deriveYearsExperienceHint(profile),
    contact: {
      email: profile.personal.email,
      phone: profile.personal.phone,
      location: profile.personal.location,
      linkedinUrl: profile.personal.linkedinUrl,
      githubUrl: profile.personal.githubUrl
    }
  };
}
