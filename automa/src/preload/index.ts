import { contextBridge, ipcRenderer } from 'electron';
import { CHANNELS } from '../shared/channels';
import type { AutomaApi } from '../shared/api';

const api: AutomaApi = {
  settings: {
    get: () => ipcRenderer.invoke(CHANNELS.SETTINGS_GET),
    update: (partial) => ipcRenderer.invoke(CHANNELS.SETTINGS_UPDATE, partial)
  },
  profile: {
    get: () => ipcRenderer.invoke(CHANNELS.PROFILE_GET),
    save: (profile) => ipcRenderer.invoke(CHANNELS.PROFILE_SAVE, profile),
    update: (partial) => ipcRenderer.invoke(CHANNELS.PROFILE_UPDATE, partial),
    addResume: (input) => ipcRenderer.invoke(CHANNELS.PROFILE_ADD_RESUME, input)
  },
  automation: {
    status: () => ipcRenderer.invoke(CHANNELS.AUTOMATION_STATUS),
    initSession: (input) => ipcRenderer.invoke(CHANNELS.AUTOMATION_INIT_SESSION, input),
    getPortalSessions: () => ipcRenderer.invoke(CHANNELS.AUTOMATION_GET_PORTAL_SESSIONS),
    simulateLinkedIn: (input) => ipcRenderer.invoke(CHANNELS.AUTOMATION_SIMULATE_LINKEDIN, input),
    runLinkedInBatch: (input) => ipcRenderer.invoke(CHANNELS.AUTOMATION_RUN_LINKEDIN_BATCH, input)
  },
  llm: {
    ping: () => ipcRenderer.invoke(CHANNELS.LLM_PING),
    evaluateJob: (jobId) => ipcRenderer.invoke(CHANNELS.LLM_EVALUATE_JOB, jobId)
  },
  discover: {
    getPortalConfig: () => ipcRenderer.invoke(CHANNELS.DISCOVER_GET_PORTAL_CONFIG),
    scanPortals: (input) => ipcRenderer.invoke(CHANNELS.DISCOVER_SCAN_PORTALS, input),
    searchJobs: (input) => ipcRenderer.invoke(CHANNELS.DISCOVER_SEARCH_JOBS, input)
  },
  documents: {
    generateTailored: (input) => ipcRenderer.invoke(CHANNELS.DOCUMENTS_GENERATE_TAILORED, input),
    listForJob: (jobId) => ipcRenderer.invoke(CHANNELS.DOCUMENTS_LIST_FOR_JOB, jobId)
  },
  diagnostics: {
    run: () => ipcRenderer.invoke(CHANNELS.DIAGNOSTICS_RUN)
  },
  dataContract: {
    validate: () => ipcRenderer.invoke(CHANNELS.DATA_CONTRACT_VALIDATE)
  },
  reliability: {
    status: () => ipcRenderer.invoke(CHANNELS.RELIABILITY_STATUS),
    updateConfig: (partial) => ipcRenderer.invoke(CHANNELS.RELIABILITY_UPDATE_CONFIG, partial),
    triggerJob: (job) => ipcRenderer.invoke(CHANNELS.RELIABILITY_TRIGGER_JOB, job)
  },
  pipeline: {
    listJobs: (filters) => ipcRenderer.invoke(CHANNELS.PIPELINE_LIST_JOBS, filters),
    listApplications: (filters) =>
      ipcRenderer.invoke(CHANNELS.PIPELINE_LIST_APPLICATIONS, filters),
    getAnalyticsSummary: (input) =>
      ipcRenderer.invoke(CHANNELS.PIPELINE_GET_ANALYTICS_SUMMARY, input),
    runIntegrityJobs: (input) => ipcRenderer.invoke(CHANNELS.PIPELINE_RUN_INTEGRITY_JOBS, input),
    listRunEvents: (input) => ipcRenderer.invoke(CHANNELS.PIPELINE_LIST_RUN_EVENTS, input),
    listReviewQueue: (limit) => ipcRenderer.invoke(CHANNELS.PIPELINE_LIST_REVIEW_QUEUE, limit),
    applyReviewDecision: (input) => ipcRenderer.invoke(CHANNELS.PIPELINE_APPLY_REVIEW_DECISION, input),
    listRecoverableRuns: (limit) => ipcRenderer.invoke(CHANNELS.PIPELINE_LIST_RECOVERABLE_RUNS, limit),
    resumeRecoverableRun: (input) =>
      ipcRenderer.invoke(CHANNELS.PIPELINE_RESUME_RECOVERABLE_RUN, input),
    exportData: () => ipcRenderer.invoke(CHANNELS.PIPELINE_EXPORT_DATA),
    importData: (input) => ipcRenderer.invoke(CHANNELS.PIPELINE_IMPORT_DATA, input),
    clearOperationalData: () => ipcRenderer.invoke(CHANNELS.PIPELINE_CLEAR_OPERATIONAL_DATA),
    createJob: (input) => ipcRenderer.invoke(CHANNELS.PIPELINE_CREATE_JOB, input),
    createApplication: (input) => ipcRenderer.invoke(CHANNELS.PIPELINE_CREATE_APPLICATION, input)
  }
};

contextBridge.exposeInMainWorld('automaApi', api);
