-- Private launch data must not travel in FlowRun state, events, replay or exports.
CREATE TABLE flow_run_agents (
  run_id TEXT NOT NULL REFERENCES flow_runs(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL,
  agent TEXT NOT NULL CHECK (json_valid(agent)),
  launch_extras TEXT NOT NULL CHECK (json_valid(launch_extras)),
  PRIMARY KEY (run_id, agent_id)
);
