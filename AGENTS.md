# WannaEnglishserver Agent Instructions

These instructions apply only to this backend repository.

## Repositories And Environments

- Local backend repository: `/Users/jianshuqiao/Applications/MiniGame/WannaEnglishserver`.
- Production server directory: `/www/wwwroot/WannaEnglishserver`; production branch is `main`; production database is the existing live database.
- Staging server directory: `/www/wwwroot/WannaEnglishserver-test`; deploy only the accepted `develop` commit; staging database is `forgeti_test`.
- The staging and production processes may share one host, but must remain separate processes, directories, environment files, domains, and databases.
- Never read secrets into chat, commit `.env`, overwrite environment files, or treat a server-generated file as disposable.

## Branch Workflow

- Use long-lived `develop` for normal development. Before a new development cycle, sync new `main` commits into `develop`, after checking and preserving all existing worktree changes.
- Create a short-lived `codex/<short-feature-name>` from `develop` only when parallel independent work is needed; merge verified work back to `develop` first.
- Develop and verify on `develop`. Deploy only the accepted `develop` commit to the staging backend directory and staging database.
- Merge to `main` only after staging verification, normally through a PR. Do not push, create/merge a PR, or deploy production unless the user explicitly authorizes it.
- Before any branch switch or deployment, inspect `git status --short --branch`; preserve all existing staged, unstaged, and untracked changes.

## Staging And Production Deployments

- Staging API: `https://test-api.lyzlearn.com`, server directory `/www/wwwroot/WannaEnglishserver-test`, database `forgeti_test`.
- Production API: `https://api.lyzlearn.com`, server directory `/www/wwwroot/WannaEnglishserver`, production database.
- Codex can access the Baota server through SSH alias `baota`. For server Git/PM2 operations in the staging checkout, run Git as its owner (`www`) where needed; do not add a global `safe.directory` exception to work around ownership checks.
- Test first: inspect local and remote target branch, remote `git status`, `.env` variable names without exposing values, PM2/BT process, port, and database target. Update only the staging instance; install dependencies only when package manifests/lockfile changed, restart the staging process, and verify logs and real HTTPS endpoints.
- Never overwrite, clean, or commit pre-existing remote changes such as `.env`, lockfile edits, `.htaccess`, `.user.ini`, `.well-known`, or backups. If such changes block an update, preserve them and ask how to proceed.
- Production deploys only a reviewed `main` commit. Before deploy, inspect changes, confirm dependency/lockfile needs, assess database migration, and make a database backup when applicable.
- Codex can inspect and operate the configured MySQL databases through the server connection. Identify the target database explicitly before every operation; use `forgeti_test` for staging validation and never infer the target from a shell's current directory.
- Before any migration or database write, inspect current schema/data and the migration's affected tables/rows. Database deletes, overwrites, bulk updates, and schema changes require impact and rollback explanation plus user confirmation before execution. Do staging migrations first, then recheck actual schema/data and test endpoints.
- Any production database write or migration requires a verified backup and explicit user authorization, even if the SQL appears additive or idempotent. Never copy staging user/test data into production.
- Keep Node ports behind HTTPS reverse proxy; do not expose application ports directly to the public internet.

## Remote Sync Procedure

1. Confirm the requested target is staging or production. Default to staging; production needs explicit authorization.
2. Check that the local `develop` worktree is on the intended commit and has no uncommitted feature changes. Push it explicitly with `git push origin develop`; never substitute `main`.
3. Inspect the staging checkout as owner `www` before changing it:

   ```bash
   sudo -u www git -C /www/wwwroot/WannaEnglishserver-test status --short --branch
   sudo -u www git -C /www/wwwroot/WannaEnglishserver-test rev-parse --short HEAD
   sudo -u www git -C /www/wwwroot/WannaEnglishserver-test fetch origin develop
   ```

   Verify the fetched SHA and compare remote modified/untracked paths with the incoming commit. If paths overlap or safety is unclear, stop and report. Never stash, reset, clean, overwrite, or commit existing server changes.

4. Confirm the staging `.env` and selected database both point to `forgeti_test` without displaying secrets. Read the migration from the fetched commit. Inspect target schema, indexes, row counts and affected data. Explain the exact impact and recovery plan and get explicit confirmation for schema changes, overwrites, bulk updates, backfills or cache batch inserts. Apply and verify any required migration before updating the worktree or activating the feature.
5. Update the staging checkout only by fast-forward:

   ```bash
   sudo -u www git -C /www/wwwroot/WannaEnglishserver-test merge --ff-only origin/develop
   ```

   Evaluate dependency installation only when the manifests or lockfile change. Preserve unrelated server changes to the lockfile. Verify `WannaEnglishserver_test` has loaded the selected commit and feature flags, restarting only that project if needed.
6. Check the startup log, real staging HTTPS API and relevant database state. Report the `develop` SHA, service, database target, migration, feature flags and verification performed.

## Production Release

1. Verify the reviewed backend `main` commit against the accepted staging release and identify the exact SHA. Before applying changes, inspect `ForgetiServer`, its PID, cwd and listener, and the branch, HEAD and worktree at `/www/wwwroot/WannaEnglishserver`. Confirm `DB_NAME=forgeti` in the project `.env` and verify the database selected by the connection without exposing credentials. Check production's incoming changes for dependencies, migrations, feature flags and conflicts with existing server files.
2. After release authorization, push the selected `main` commit to `origin/main` and fetch it on Baota as the checkout owner (`www`). If the server cannot reach GitHub, a Git bundle may transfer that same authorized `main` commit over `ssh baota`. Verify the bundle, its prerequisites and the expected SHA before importing the ref. In both cases verify the target SHA and ancestry before any `git merge --ff-only`. Stop if the checkout has diverged or incoming changes overlap existing server files.
3. If a migration is needed, verify it was exercised on `forgeti_test`. Inspect the production schema and affected rows, explain the impact and recovery plan, and get authorization for the migration. Verify the backup and its target before applying the approved SQL from the selected commit. Recheck columns, indexes and relevant data afterward. Cache fills and backfills are separate operations. Complete required compatible migrations before new code or flags that depend on them can take effect, including during automatic restarts.
4. Fast-forward the production checkout to the verified SHA. Evaluate dependency installation only when the manifests or lockfile change. Apply only the approved feature flag changes and preserve unrelated `.env` settings. Verify whether the current supervisor already restarted `ForgetiServer` with the intended configuration. Otherwise restart that project through its configured supervisor. Check PID, cwd, listener and startup logs, then verify the real HTTPS API and a representative legacy endpoint.
5. Record `main` and the running SHA, the DB target, migration, backup and feature flag status, and the exact verification performed. An unauthenticated `401` for a login-required endpoint verifies the route and auth response. Verify the authenticated behavior separately. A read-only service check against `forgeti` can confirm selection behavior without writing user data. Record a WeChat login and request as pending until exercised in the actual client.

## Validation

- JavaScript edits: `node --check` and `git diff --check`.
- API edits: use the real staging HTTPS API and verify expected behavior. Do not test writes against production without explicit authorization.
- Database changes: follow root project instructions and the database migration skill.
- Report which branch, server instance, database, and endpoints were actually tested. Distinguish local/static checks from deployment and runtime verification.

## Project Rules

Follow the backend conventions in `README.md` and the `wannaenglish-backend` skill. Preserve existing API compatibility, China timezone behavior, protected vocabulary tables, and multiplayer state semantics.
