-- Add manual production counter for production board tasks
ALTER TABLE "Task" ADD COLUMN "producedCount" INTEGER NOT NULL DEFAULT 0;
