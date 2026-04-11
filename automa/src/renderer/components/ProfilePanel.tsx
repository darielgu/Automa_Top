import { useEffect, useMemo, useState, type ChangeEvent, type ReactElement } from 'react';
import type { Profile } from '../../shared/types';

function serializeWorkAuthRules(profile: Profile): string {
  const rules = profile.preferences.workAuthorizationByCountry ?? [];
  return rules
    .map((rule) => `${rule.country}|${rule.authorized ? 'yes' : 'no'}|${rule.requiresSponsorship ? 'yes' : 'no'}`)
    .join('\n');
}

function parseWorkAuthRules(value: string): Profile['preferences']['workAuthorizationByCountry'] {
  return value
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [countryRaw, authorizedRaw, sponsorshipRaw] = line.split('|').map((item) => item.trim());
      return {
        country: countryRaw || '',
        authorized: /^(yes|true|1)$/i.test(authorizedRaw || ''),
        requiresSponsorship: /^(yes|true|1)$/i.test(sponsorshipRaw || '')
      };
    })
    .filter((rule) => rule.country);
}

function createEmptyProfile(): Profile {
  return {
    id: 'default-profile',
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

export function ProfilePanel(): ReactElement {
  const [profile, setProfile] = useState<Profile>(createEmptyProfile());
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [resumeLabel, setResumeLabel] = useState('');
  const [resumeArchetype, setResumeArchetype] = useState('');
  const [lastSuggestionSummary, setLastSuggestionSummary] = useState<string | null>(null);

  async function loadProfile(): Promise<void> {
    setLoading(true);
    setError(null);
    try {
      const data = await window.automaApi.profile.get();
      setProfile(data);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Failed to load profile.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadProfile();
  }, []);

  function updatePersonalField(field: keyof Profile['personal'], value: string): void {
    setProfile((current) => ({
      ...current,
      personal: {
        ...current.personal,
        [field]: value
      }
    }));
  }

  function updateProfessionalField(
    field: keyof Omit<Profile['professional'], 'skills' | 'languages'>,
    value: string
  ): void {
    setProfile((current) => ({
      ...current,
      professional: {
        ...current.professional,
        [field]: value
      }
    }));
  }

  function updateSkills(event: ChangeEvent<HTMLInputElement>): void {
    const skills = event.target.value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    setProfile((current) => ({
      ...current,
      professional: {
        ...current.professional,
        skills
      }
    }));
  }

  function updatePreferenceField(
    field: keyof Omit<
      Profile['preferences'],
      'targetRoles' | 'preferredLocations' | 'workAuthorizationByCountry' | 'willingToRelocate'
    >,
    value: string
  ): void {
    setProfile((current) => ({
      ...current,
      preferences: {
        ...current.preferences,
        [field]: value
      }
    }));
  }

  function updatePreferenceBooleanField(
    field: 'willingToRelocate',
    value: boolean
  ): void {
    setProfile((current) => ({
      ...current,
      preferences: {
        ...current.preferences,
        [field]: value
      }
    }));
  }

  function updateWorkAuthByCountry(event: ChangeEvent<HTMLTextAreaElement>): void {
    const parsed = parseWorkAuthRules(event.target.value);
    setProfile((current) => ({
      ...current,
      preferences: {
        ...current.preferences,
        workAuthorizationByCountry: parsed
      }
    }));
  }

  function updateLanguages(event: ChangeEvent<HTMLInputElement>): void {
    const languages = event.target.value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    setProfile((current) => ({
      ...current,
      professional: {
        ...current.professional,
        languages
      }
    }));
  }

  function updateDemographicField(field: keyof Profile['demographics'], value: string): void {
    setProfile((current) => ({
      ...current,
      demographics: {
        ...current.demographics,
        [field]: value
      }
    }));
  }

  function updateEducationField(field: keyof Profile['education'][number], value: string): void {
    setProfile((current) => {
      const [first = { institution: '', degree: '', year: '' }, ...rest] = current.education;
      return {
        ...current,
        education: [
          {
            ...first,
            [field]: value
          },
          ...rest
        ]
      };
    });
  }

  function updateTranscriptPath(value: string): void {
    setProfile((current) => ({
      ...current,
      documents: {
        ...current.documents,
        transcriptPath: value
      }
    }));
  }

  async function handleSave(): Promise<void> {
    setSaving(true);
    setError(null);
    setStatus(null);
    try {
      const saved = await window.automaApi.profile.save(profile);
      setProfile(saved);
      setStatus('Profile saved.');
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Failed to save profile.');
    } finally {
      setSaving(false);
    }
  }

  async function handleAddResume(): Promise<void> {
    setUploading(true);
    setError(null);
    setStatus(null);
    try {
      const result = await window.automaApi.profile.addResume({
        label: resumeLabel.trim() || undefined,
        archetype: resumeArchetype.trim() || undefined
      });
      if (!result) {
        setStatus('Resume upload canceled.');
        return;
      }

      setProfile(result.profile);
      setResumeLabel('');
      setResumeArchetype('');
      setStatus(`Resume added: ${result.resume.label}`);

      const headings = result.suggestions.headings.slice(0, 5).join(', ') || 'none';
      setLastSuggestionSummary(
        `Parser: ${result.parser.source}, extracted chars: ${result.parser.extractedChars}, headings: ${headings}`
      );
    } catch (uploadError) {
      setError(uploadError instanceof Error ? uploadError.message : 'Failed to add resume.');
    } finally {
      setUploading(false);
    }
  }

  const skillsCsv = useMemo(() => profile.professional.skills.join(', '), [profile.professional.skills]);
  const languagesCsv = useMemo(
    () => (profile.professional.languages ?? []).join(', '),
    [profile.professional.languages]
  );
  const workAuthRulesText = useMemo(() => serializeWorkAuthRules(profile), [profile]);
  const primaryEducation = profile.education[0] ?? {
    institution: '',
    degree: '',
    year: ''
  };

  return (
    <section className="panel">
      <h2>Profile</h2>
      <p>Manage candidate data and upload base resumes for future tailoring and auto-apply flows.</p>

      {loading ? <p>Loading profile...</p> : null}
      {error ? <p className="error">Error: {error}</p> : null}
      {status ? <p>{status}</p> : null}
      {lastSuggestionSummary ? <p>{lastSuggestionSummary}</p> : null}

      <div className="form-grid">
        <label>
          Full Name
          <input
            value={profile.personal.fullName}
            onChange={(event) => updatePersonalField('fullName', event.target.value)}
          />
        </label>
        <label>
          Email
          <input
            value={profile.personal.email}
            onChange={(event) => updatePersonalField('email', event.target.value)}
          />
        </label>
        <label>
          Preferred Name
          <input
            value={profile.personal.preferredName ?? ''}
            onChange={(event) => updatePersonalField('preferredName', event.target.value)}
          />
        </label>
        <label>
          Name Pronunciation
          <input
            value={profile.personal.namePronunciation ?? ''}
            onChange={(event) => updatePersonalField('namePronunciation', event.target.value)}
          />
        </label>
        <label>
          Phone
          <input
            value={profile.personal.phone}
            onChange={(event) => updatePersonalField('phone', event.target.value)}
          />
        </label>
        <label>
          Location
          <input
            value={profile.personal.location}
            onChange={(event) => updatePersonalField('location', event.target.value)}
          />
        </label>
        <label>
          LinkedIn URL
          <input
            value={profile.personal.linkedinUrl}
            onChange={(event) => updatePersonalField('linkedinUrl', event.target.value)}
          />
        </label>
        <label>
          GitHub URL
          <input
            value={profile.personal.githubUrl}
            onChange={(event) => updatePersonalField('githubUrl', event.target.value)}
          />
        </label>
        <label>
          Portfolio URL
          <input
            value={profile.personal.portfolioUrl ?? ''}
            onChange={(event) => updatePersonalField('portfolioUrl', event.target.value)}
          />
        </label>
        <label>
          Current Title
          <input
            value={profile.professional.currentTitle}
            onChange={(event) => updateProfessionalField('currentTitle', event.target.value)}
          />
        </label>
        <label>
          Current Company
          <input
            value={profile.professional.currentCompany ?? ''}
            onChange={(event) => updateProfessionalField('currentCompany', event.target.value)}
          />
        </label>
        <label>
          Graduation Year
          <input
            value={profile.professional.graduationYear ?? ''}
            onChange={(event) => updateProfessionalField('graduationYear', event.target.value)}
          />
        </label>
        <label>
          School
          <input
            value={primaryEducation.institution}
            onChange={(event) => updateEducationField('institution', event.target.value)}
          />
        </label>
        <label>
          Degree
          <input
            value={primaryEducation.degree}
            onChange={(event) => updateEducationField('degree', event.target.value)}
          />
        </label>
        <label>
          Education Year
          <input value={primaryEducation.year} onChange={(event) => updateEducationField('year', event.target.value)} />
        </label>
        <label>
          Gender
          <input
            value={profile.demographics.gender}
            onChange={(event) => updateDemographicField('gender', event.target.value)}
          />
        </label>
        <label>
          Hispanic/Latino Status
          <input
            value={profile.demographics.hispanicLatino}
            onChange={(event) => updateDemographicField('hispanicLatino', event.target.value)}
          />
        </label>
        <label>
          Veteran Status
          <input
            value={profile.demographics.veteranStatus}
            onChange={(event) => updateDemographicField('veteranStatus', event.target.value)}
          />
        </label>
        <label>
          Disability Status
          <input
            value={profile.demographics.disabilityStatus}
            onChange={(event) => updateDemographicField('disabilityStatus', event.target.value)}
          />
        </label>
        <label className="wide">
          Transcript Path
          <input
            value={profile.documents.transcriptPath ?? ''}
            onChange={(event) => updateTranscriptPath(event.target.value)}
          />
        </label>
        <label className="wide">
          Skills (comma separated)
          <input value={skillsCsv} onChange={updateSkills} />
        </label>
        <label className="wide">
          Languages (comma separated)
          <input value={languagesCsv} onChange={updateLanguages} />
        </label>
        <label className="wide">
          Summary
          <textarea
            value={profile.professional.summary}
            onChange={(event) => updateProfessionalField('summary', event.target.value)}
            rows={4}
          />
        </label>
        <label className="wide">
          Willing To Relocate
          <select
            value={profile.preferences.willingToRelocate ? 'yes' : 'no'}
            onChange={(event) => updatePreferenceBooleanField('willingToRelocate', event.target.value === 'yes')}
          >
            <option value="yes">Yes</option>
            <option value="no">No</option>
          </select>
        </label>
        <label className="wide">
          Work Authorization Notes
          <input
            value={profile.preferences.workAuthorization}
            onChange={(event) => updatePreferenceField('workAuthorization', event.target.value)}
          />
        </label>
        <label className="wide">
          Work Authorization By Country (`country|authorized|requires_sponsorship`)
          <textarea
            value={workAuthRulesText}
            onChange={updateWorkAuthByCountry}
            rows={4}
            placeholder={'United States|yes|no\nFrance|yes|yes'}
          />
        </label>
      </div>

      <div className="toolbar">
        <button type="button" onClick={() => void handleSave()} disabled={saving || loading}>
          {saving ? 'Saving...' : 'Save Profile'}
        </button>
      </div>

      <h3>Base Resumes ({profile.documents.baseResumes.length})</h3>
      <div className="form-grid">
        <label>
          Resume Label (optional)
          <input value={resumeLabel} onChange={(event) => setResumeLabel(event.target.value)} />
        </label>
        <label>
          Archetype (optional)
          <input
            value={resumeArchetype}
            onChange={(event) => setResumeArchetype(event.target.value)}
          />
        </label>
      </div>
      <div className="toolbar">
        <button type="button" onClick={() => void handleAddResume()} disabled={uploading || loading}>
          {uploading ? 'Uploading...' : 'Upload Resume'}
        </button>
      </div>
      <ul className="list">
        {profile.documents.baseResumes.map((resume) => (
          <li key={resume.id}>
            <strong>{resume.label}</strong> ({resume.extension})
            <div className="meta">
              {resume.fileName} | {resume.extractedTextChars} chars | uploaded {resume.uploadedAt}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
