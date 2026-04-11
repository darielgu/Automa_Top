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
    preferredName: profile.personal.preferredName || undefined,
    namePronunciation: profile.personal.namePronunciation || undefined,
    currentTitle: profile.professional.currentTitle || 'Software Engineer',
    currentCompany: profile.professional.currentCompany || undefined,
    summary: profile.professional.summary || '',
    skills: profile.professional.skills,
    languages: profile.professional.languages ?? [],
    targetRoles: profile.preferences.targetRoles,
    preferredLocations: profile.preferences.preferredLocations,
    willingToRelocate: profile.preferences.willingToRelocate,
    remotePreference: profile.preferences.remotePreference,
    demographics: profile.demographics,
    workAuthorization: profile.preferences.workAuthorization,
    workAuthorizationByCountry: profile.preferences.workAuthorizationByCountry ?? [],
    graduationYear: profile.professional.graduationYear || undefined,
    yearsExperienceHint: deriveYearsExperienceHint(profile),
    contact: {
      email: profile.personal.email,
      phone: profile.personal.phone,
      location: profile.personal.location,
      linkedinUrl: profile.personal.linkedinUrl,
      githubUrl: profile.personal.githubUrl,
      portfolioUrl: profile.personal.portfolioUrl || undefined
    }
  };
}
