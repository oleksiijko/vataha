-- A reviewed excerpt belongs only to the pending launch. It expires with that approval.
ALTER TABLE task_start_agents ADD COLUMN handoff_context TEXT;
