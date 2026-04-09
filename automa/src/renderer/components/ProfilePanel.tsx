import { useEffect, useMemo, useState, type ChangeEvent, type ReactElement } from 'react';
import type { Profile } from '../../shared/types';

function createEmptyProfile(): Profile {
  return {
    id: 'default-profile',
    personal: {
      fullName: '',
      email: '',
      phone: '',
      location: '',
      linkedinUrl: '',
      githubUrl: ''
    },
    professional: {
      currentTitle: '',
      summary: '',
      skills: []
    },
    education: [],
    preferences: {
      targetRoles: [],
      preferredLocations: [],
      remotePreference: 'any',
      workAuthorization: ''
    },
    documents: {
      baseResumes: []
    },
    workday: {
      allowAutoLoginWorkday: false,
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
    field: keyof Omit<Profile['professional'], 'skills'>,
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
          Current Title
          <input
            value={profile.professional.currentTitle}
            onChange={(event) => updateProfessionalField('currentTitle', event.target.value)}
          />
        </label>
        <label className="wide">
          Skills (comma separated)
          <input value={skillsCsv} onChange={updateSkills} />
        </label>
        <label className="wide">
          Summary
          <textarea
            value={profile.professional.summary}
            onChange={(event) => updateProfessionalField('summary', event.target.value)}
            rows={4}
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
