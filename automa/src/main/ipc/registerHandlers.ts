import { dialog, ipcMain } from 'electron';
import { CHANNELS } from '../../shared/channels';
import type {
  AddResumeInput,
  CreateApplicationInput,
  CreateJobInput,
  GenerateTailoredDocumentInput,
  PipelineImportInput,
  PipelineFilters,
  Profile,
  ProfilePatch
} from '../../shared/types';
import {
  applyReviewDecision,
  clearOperationalData,
  createApplication,
  createJob,
  exportPipelineData,
  importPipelineData,
  getAnalyticsSummary,
  listGeneratedDocumentsForJob,
  listApplications,
  listJobs,
  listRecoverableRuns,
  listReviewQueue,
  listRunEvents,
  resumeRecoverableRun
} from '../services/pipelineService';
import { runPipelineIntegrityJobs } from '../services/pipelineIntegrityService';
import { runDiagnostics } from '../services/diagnosticsService';
import { validateDataContracts } from '../services/dataContractService';
import {
  getReliabilityStatus,
  triggerReliabilityJob,
  updateReliabilityConfig
} from '../services/runtimeReliabilityService';
import {
  getPortalConfig,
  scanPortals,
  searchJobs
} from '../services/discoverService';
import {
  addResume,
  getProfile,
  saveProfile,
  updateProfile
} from '../services/profileService';
import { evaluateJob } from '../services/llm/evaluationEngine';
import { pingProvider } from '../services/llm/llmProviderAdapter';
import {
  getPortalSessionStatuses,
  initAutomationSession,
  getAutomationStatus
} from '../services/automation/automationService';
import {
  runLinkedInBatchApply,
  simulateLinkedInEasyApply
} from '../services/automation/autoApplyService';
import { getSettings, updateSettings } from '../services/settingsService';
import { generateTailoredDocument } from '../services/document/documentTailorService';

export function registerIpcHandlers(): void {
  ipcMain.handle(CHANNELS.SETTINGS_GET, async () => getSettings());

  ipcMain.handle(CHANNELS.SETTINGS_UPDATE, async (_event, partial: unknown) =>
    updateSettings(partial as Parameters<typeof updateSettings>[0])
  );

  ipcMain.handle(CHANNELS.PROFILE_GET, async () => getProfile());
  ipcMain.handle(CHANNELS.PROFILE_SAVE, async (_event, profile: Profile) => saveProfile(profile));
  ipcMain.handle(CHANNELS.PROFILE_UPDATE, async (_event, partial: ProfilePatch) =>
    updateProfile(partial)
  );
  ipcMain.handle(CHANNELS.PROFILE_ADD_RESUME, async (_event, input?: AddResumeInput) => {
    let selectedPath = input?.filePath;
    if (!selectedPath) {
      const selection = await dialog.showOpenDialog({
        title: 'Select Resume',
        properties: ['openFile'],
        filters: [
          {
            name: 'Resume files',
            extensions: ['pdf', 'docx', 'txt', 'md']
          }
        ]
      });

      if (selection.canceled || selection.filePaths.length === 0) {
        return null;
      }
      selectedPath = selection.filePaths[0];
    }

    return addResume(selectedPath, input?.label, input?.archetype);
  });

  ipcMain.handle(CHANNELS.AUTOMATION_STATUS, async () => getAutomationStatus());
  ipcMain.handle(CHANNELS.AUTOMATION_INIT_SESSION, async (_event, input?: unknown) =>
    initAutomationSession((input ?? {}) as Parameters<typeof initAutomationSession>[0])
  );
  ipcMain.handle(CHANNELS.AUTOMATION_GET_PORTAL_SESSIONS, async () => getPortalSessionStatuses());
  ipcMain.handle(CHANNELS.AUTOMATION_SIMULATE_LINKEDIN, async (_event, input: unknown) =>
    simulateLinkedInEasyApply(input as Parameters<typeof simulateLinkedInEasyApply>[0])
  );
  ipcMain.handle(CHANNELS.AUTOMATION_RUN_LINKEDIN_BATCH, async (_event, input: unknown) =>
    runLinkedInBatchApply(input as Parameters<typeof runLinkedInBatchApply>[0])
  );

  ipcMain.handle(CHANNELS.LLM_PING, async () => {
    return pingProvider();
  });
  ipcMain.handle(CHANNELS.LLM_EVALUATE_JOB, async (_event, jobId: string) => evaluateJob(jobId));

  ipcMain.handle(CHANNELS.DISCOVER_GET_PORTAL_CONFIG, async () => getPortalConfig());
  ipcMain.handle(CHANNELS.DISCOVER_SCAN_PORTALS, async (_event, input?: unknown) =>
    scanPortals((input ?? {}) as Parameters<typeof scanPortals>[0])
  );
  ipcMain.handle(CHANNELS.DISCOVER_SEARCH_JOBS, async (_event, input?: unknown) =>
    searchJobs((input ?? {}) as Parameters<typeof searchJobs>[0])
  );
  ipcMain.handle(CHANNELS.DOCUMENTS_GENERATE_TAILORED, async (_event, input: unknown) =>
    generateTailoredDocument(input as GenerateTailoredDocumentInput)
  );
  ipcMain.handle(CHANNELS.DOCUMENTS_LIST_FOR_JOB, async (_event, jobId: string) =>
    listGeneratedDocumentsForJob(jobId)
  );
  ipcMain.handle(CHANNELS.DIAGNOSTICS_RUN, async () => runDiagnostics());
  ipcMain.handle(CHANNELS.DATA_CONTRACT_VALIDATE, async () => validateDataContracts());
  ipcMain.handle(CHANNELS.RELIABILITY_STATUS, async () => getReliabilityStatus());
  ipcMain.handle(CHANNELS.RELIABILITY_UPDATE_CONFIG, async (_event, partial: unknown) =>
    updateReliabilityConfig((partial ?? {}) as Parameters<typeof updateReliabilityConfig>[0])
  );
  ipcMain.handle(CHANNELS.RELIABILITY_TRIGGER_JOB, async (_event, job: unknown) =>
    triggerReliabilityJob(job as Parameters<typeof triggerReliabilityJob>[0])
  );

  ipcMain.handle(CHANNELS.PIPELINE_LIST_JOBS, async (_event, filters?: PipelineFilters) =>
    listJobs(filters)
  );

  ipcMain.handle(
    CHANNELS.PIPELINE_LIST_APPLICATIONS,
    async (_event, filters?: PipelineFilters) => listApplications(filters)
  );
  ipcMain.handle(
    CHANNELS.PIPELINE_GET_ANALYTICS_SUMMARY,
    async (_event, input?: unknown) =>
      getAnalyticsSummary(
        (input ?? {}) as Parameters<typeof getAnalyticsSummary>[0]
      )
  );
  ipcMain.handle(CHANNELS.PIPELINE_RUN_INTEGRITY_JOBS, async (_event, input?: unknown) =>
    runPipelineIntegrityJobs((input ?? {}) as Parameters<typeof runPipelineIntegrityJobs>[0])
  );
  ipcMain.handle(
    CHANNELS.PIPELINE_LIST_RUN_EVENTS,
    async (_event, input?: unknown) => listRunEvents((input ?? {}) as Parameters<typeof listRunEvents>[0])
  );
  ipcMain.handle(CHANNELS.PIPELINE_LIST_REVIEW_QUEUE, async (_event, limit?: number) =>
    listReviewQueue(limit)
  );
  ipcMain.handle(CHANNELS.PIPELINE_APPLY_REVIEW_DECISION, async (_event, input: unknown) =>
    applyReviewDecision(input as Parameters<typeof applyReviewDecision>[0])
  );
  ipcMain.handle(CHANNELS.PIPELINE_LIST_RECOVERABLE_RUNS, async (_event, limit?: number) =>
    listRecoverableRuns(limit)
  );
  ipcMain.handle(CHANNELS.PIPELINE_RESUME_RECOVERABLE_RUN, async (_event, input: unknown) =>
    resumeRecoverableRun(input as Parameters<typeof resumeRecoverableRun>[0])
  );
  ipcMain.handle(CHANNELS.PIPELINE_EXPORT_DATA, async () => exportPipelineData());
  ipcMain.handle(CHANNELS.PIPELINE_IMPORT_DATA, async (_event, input?: PipelineImportInput) => {
    let selectedPath = input?.filePath;
    if (!selectedPath) {
      const selection = await dialog.showOpenDialog({
        title: 'Import Pipeline Backup',
        properties: ['openFile'],
        filters: [
          {
            name: 'JSON backup files',
            extensions: ['json']
          }
        ]
      });

      if (selection.canceled || selection.filePaths.length === 0) {
        return null;
      }
      selectedPath = selection.filePaths[0];
    }

    return importPipelineData({
      filePath: selectedPath,
      replaceExisting: Boolean(input?.replaceExisting)
    });
  });
  ipcMain.handle(CHANNELS.PIPELINE_CLEAR_OPERATIONAL_DATA, async () => clearOperationalData());

  ipcMain.handle(CHANNELS.PIPELINE_CREATE_JOB, async (_event, input: CreateJobInput) =>
    createJob(input)
  );

  ipcMain.handle(
    CHANNELS.PIPELINE_CREATE_APPLICATION,
    async (_event, input: CreateApplicationInput) => createApplication(input)
  );
}
