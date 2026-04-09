-- AlterTable
ALTER TABLE "Application" ADD COLUMN "notes" TEXT;
ALTER TABLE "Application" ADD COLUMN "reasonCode" TEXT;

-- AlterTable
ALTER TABLE "Job" ADD COLUMN "evaluationAt" DATETIME;
ALTER TABLE "Job" ADD COLUMN "evaluationJson" JSONB;
ALTER TABLE "Job" ADD COLUMN "evaluationModel" TEXT;
ALTER TABLE "Job" ADD COLUMN "evaluationProv" TEXT;
ALTER TABLE "Job" ADD COLUMN "scoreReasons" JSONB;

-- CreateTable
CREATE TABLE "RunApplication" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "runId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "applicationId" TEXT,
    "state" TEXT NOT NULL,
    "reasonCode" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "startedAt" DATETIME,
    "finishedAt" DATETIME,
    CONSTRAINT "RunApplication_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "RunApplication_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "RunApplication_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Question" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "applicationId" TEXT NOT NULL,
    "runId" TEXT,
    "jobId" TEXT,
    "rawLabel" TEXT NOT NULL,
    "normalizedLabel" TEXT NOT NULL,
    "fieldType" TEXT NOT NULL,
    "optionsJson" JSONB,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Question_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Question_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Answer" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "questionId" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "answerType" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "answerText" TEXT NOT NULL,
    "numericValue" REAL,
    "currencyCode" TEXT,
    "selectedOptionsJson" JSONB,
    "rawLlmOutput" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Answer_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "Question" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Answer_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Story" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "profileId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "situation" TEXT,
    "task" TEXT,
    "action" TEXT,
    "result" TEXT,
    "tagsJson" JSONB,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Story_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "Profile" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "RunEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "runId" TEXT,
    "applicationId" TEXT,
    "stage" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "detailsJson" JSONB,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RunEvent_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "RunEvent_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "LlmUsage" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "runId" TEXT,
    "applicationId" TEXT,
    "operation" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "promptTokens" INTEGER,
    "completionTokens" INTEGER,
    "totalTokens" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LlmUsage_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "LlmUsage_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Run" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "mode" TEXT,
    "configJson" JSONB NOT NULL,
    "statsJson" JSONB
);
INSERT INTO "new_Run" ("configJson", "finishedAt", "id", "startedAt", "statsJson") SELECT "configJson", "finishedAt", "id", "startedAt", "statsJson" FROM "Run";
DROP TABLE "Run";
ALTER TABLE "new_Run" RENAME TO "Run";
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "RunApplication_state_idx" ON "RunApplication"("state");

-- CreateIndex
CREATE UNIQUE INDEX "RunApplication_runId_jobId_key" ON "RunApplication"("runId", "jobId");

-- CreateIndex
CREATE INDEX "Question_normalizedLabel_idx" ON "Question"("normalizedLabel");

-- CreateIndex
CREATE INDEX "Question_fieldType_idx" ON "Question"("fieldType");

-- CreateIndex
CREATE INDEX "Answer_source_idx" ON "Answer"("source");

-- CreateIndex
CREATE INDEX "Answer_answerType_idx" ON "Answer"("answerType");

-- CreateIndex
CREATE INDEX "RunEvent_stage_idx" ON "RunEvent"("stage");

-- CreateIndex
CREATE INDEX "RunEvent_eventType_idx" ON "RunEvent"("eventType");

-- CreateIndex
CREATE INDEX "LlmUsage_provider_idx" ON "LlmUsage"("provider");

-- CreateIndex
CREATE INDEX "LlmUsage_operation_idx" ON "LlmUsage"("operation");
