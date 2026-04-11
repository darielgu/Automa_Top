import { access } from 'node:fs/promises';
import { resolve } from 'node:path';
import { _electron as electron } from 'playwright-core';

const TIMEOUT_MS = 120_000;
const DEFAULT_RESUME_PATH = 'scripts/fixtures/sandbox-resume.txt';

function serializeError(error) {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

async function runInApp(fn, arg) {
  const app = await electron.launch({ args: ['.'] });
  try {
    app.context().setDefaultTimeout(TIMEOUT_MS);
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.automaApi), null, { timeout: TIMEOUT_MS });
    return await page.evaluate(fn, arg);
  } finally {
    await app.close();
  }
}

async function main() {
  const resumePath = resolve(process.cwd(), process.env.QA_RESUME_FILE || DEFAULT_RESUME_PATH);
  await access(resumePath);

  const profileName = process.env.QA_PROFILE_FULL_NAME || 'Taylor Candidate';
  const profileEmail = process.env.QA_PROFILE_EMAIL || 'taylor.candidate.qa@example.com';
  const profilePhone = process.env.QA_PROFILE_PHONE || '+1 415-555-0101';
  const profileLocation = process.env.QA_PROFILE_LOCATION || 'San Francisco, CA';
  const profileLinkedIn =
    process.env.QA_PROFILE_LINKEDIN || 'https://www.linkedin.com/in/taylor-candidate-qa';
  const profileGithub = process.env.QA_PROFILE_GITHUB || 'https://github.com/taylor-candidate';

  const seeded = await runInApp(
    async (input) => {
      await window.automaApi.profile.update({
        personal: {
          fullName: input.profileName,
          email: input.profileEmail,
          phone: input.profilePhone,
          location: input.profileLocation,
          linkedinUrl: input.profileLinkedIn,
          githubUrl: input.profileGithub
        },
        professional: {
          currentTitle: 'Senior Software Engineer',
          summary:
            'Software engineer focused on automation, reliability, and building user-facing workflow tooling.',
          skills: ['TypeScript', 'Node.js', 'React', 'Prisma', 'Playwright', 'PostgreSQL'],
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
          disabilityStatus: 'No, I do not have a disability and have not had one in the past'
        },
        preferences: {
          targetRoles: ['Software Engineer', 'Platform Engineer'],
          preferredLocations: ['Remote', 'San Francisco, CA'],
          willingToRelocate: true,
          remotePreference: 'remote',
          workAuthorization: 'Authorized to work in the United States without sponsorship.'
        },
        documents: {
          transcriptPath: 'examples/fixtures/transcript-placeholder.txt'
        }
      });

      const addResult = await window.automaApi.profile.addResume({
        filePath: input.resumePath,
        label: 'QA Sandbox Resume',
        archetype: 'generalist'
      });
      if (!addResult) {
        throw new Error('Profile resume seeding was canceled.');
      }

      const profile = await window.automaApi.profile.get();
      return {
        fullName: profile.personal.fullName,
        email: profile.personal.email,
        resumeCount: profile.documents.baseResumes.length,
        latestResumeLabel: addResult.resume.label,
        latestResumePath: addResult.resume.storedPath
      };
    },
    {
      resumePath,
      profileName,
      profileEmail,
      profilePhone,
      profileLocation,
      profileLinkedIn,
      profileGithub
    }
  );

  console.log(`Seeded profile: ${JSON.stringify(seeded)}`);
}

main().catch((error) => {
  console.error(`Profile seed failed: ${serializeError(error)}`);
  process.exit(1);
});
