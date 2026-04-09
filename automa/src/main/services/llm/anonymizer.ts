import type { Profile } from '../../../shared/types';

interface Replacement {
  token: string;
  value: string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildReplacements(profile: Profile): Replacement[] {
  const pairs: Array<[string, string]> = [
    ['{{FULL_NAME}}', profile.personal.fullName],
    ['{{EMAIL}}', profile.personal.email],
    ['{{PHONE}}', profile.personal.phone],
    ['{{LOCATION}}', profile.personal.location],
    ['{{LINKEDIN}}', profile.personal.linkedinUrl],
    ['{{GITHUB}}', profile.personal.githubUrl]
  ];

  return pairs
    .filter(([, value]) => Boolean(value?.trim()))
    .map(([token, value]) => ({ token, value: value.trim() }))
    .sort((a, b) => b.value.length - a.value.length);
}

export function createAnonymizer(profile: Profile): {
  anonymizeText: (input: string) => string;
  restoreText: (input: string) => string;
} {
  const replacements = buildReplacements(profile);

  return {
    anonymizeText(input: string): string {
      return replacements.reduce((acc, pair) => {
        const regex = new RegExp(escapeRegExp(pair.value), 'gi');
        return acc.replace(regex, pair.token);
      }, input);
    },
    restoreText(input: string): string {
      return replacements.reduce((acc, pair) => acc.split(pair.token).join(pair.value), input);
    }
  };
}
