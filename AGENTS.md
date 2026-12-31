# AMS workspace instructions

Read [.codex/README.md](.codex/README.md) for application ownership, agent routing, and skill references. Follow the selected app's `AGENTS.md` when working in that directory.

For application work, identify the owning app from the requested behavior and affected paths, then delegate the task to its custom agent. An explicit `@mobile_app_agent`, `@super_admin_app_agent`, or `@user_app_agent` sets the initial app scope. Use the workspace README to map app paths to agents when the user gives no mention. Keep application edits with the owning agent. If delegation is unavailable, report that blocker.

`@ask` and `@Ask_P` select investigation. `@reviewer` and `@reviewer_P` select code review. With an app-agent mention, pass the selected mode to that app agent in either mention order. Without an app-agent mention, route to `Ask_P` or `reviewer_P` directly, even when the user names an app in plain text. When both modes are requested, review the scoped changes and answer any accompanying questions from the evidence.

Keep the parent turn and the selected agent read-only for both modes, even if the prompt also requests a change. Inspect and respond without editing files, running commands that alter state, or requesting write access.

For implementation, give each app agent a write scope limited to its own directory. Check resolved targets and command side effects before writing. If changes are needed outside the initial app scope, tell the user which paths or apps are affected, why the edits are needed, and which agent will take each part. Wait for explicit manual approval in chat before making or delegating those changes. Continue independent work inside the initial app scope while waiting.

After approval, hand each cross-app change to the owner of its target directory with the approved scope. Approval authorizes the handoff while each app agent keeps its original write boundary. The parent handles approved workspace-level edits with no app owner and directly requested workspace-level tasks. For shared runtime changes, route the canonical update to `user_app_agent` and any approved portal-copy updates to their respective app agents. The app agents must avoid the sync command that writes into both siblings.
