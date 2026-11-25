# WannaEnglishserver Agent Instructions

These instructions apply only to this backend repository.

## Repositories And Environments

- Local backend repository: `/Users/jianshuqiao/Applications/MiniGame/WannaEnglishserver`.
- Production server directory: `/www/wwwroot/WannaEnglishserver`; production branch is `main`; production database is the existing live database.
- Staging server directory: `/www/wwwroot/WannaEnglishserver-test`; staging branch is `codex/<feature>`; staging database is `forgeti_test`.
- The staging and production processes may share one host, but must remain separate processes, directories, environment files, domains, and databases.
- Never read secrets into chat, commit `.env`, overwrite environment files, or treat a server-generated file as disposable.

## Branch Workflow

- For a new independent feature, inspect repository status and create `codex/<short-feature-name>` from the latest `main`.
- If the feature depends on another unmerged feature branch, state that dependency and merge in dependency order. Do not silently rebase unrelated user work.
- Keep the same feature branch name across Unity/H5/backend repositories when the feature spans them; create a branch only in repositories that need changes.
- Develop and verify on the feature branch. Deploy that branch only to the staging backend directory and staging database.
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
2. Inspect the local and remote branch/status. Do not deploy an unpushed branch by silently substituting another commit or copying over unrelated files.
3. Ensure the intended commit is available to the server; fetch and switch only the staging checkout to the requested feature branch. Preserve pre-existing remote modifications and generated files.
4. Confirm the staging `.env` points to `forgeti_test` without displaying secret values. Apply an approved migration to staging only, install dependencies only if manifests/lockfile require it, restart the staging service, and inspect logs.
5. Call the real staging HTTPS API and query the staging database read-only to confirm the result. Report branch/commit, service, DB target, and verification performed.
6. For production, require reviewed `main`, backup, preflight checks, and explicit authorization before deployment or DB changes; verify logs, APIs, and actual DB afterward.

## Validation

- JavaScript edits: `node --check` and `git diff --check`.
- API edits: use the real staging HTTPS API and verify expected behavior. Do not test writes against production without explicit authorization.
- Database changes: follow root project instructions and the database migration skill.
- Report which branch, server instance, database, and endpoints were actually tested. Distinguish local/static checks from deployment and runtime verification.

## Project Rules

Follow the backend conventions in `README.md` and the `wannaenglish-backend` skill. Preserve existing API compatibility, China timezone behavior, protected vocabulary tables, and multiplayer state semantics.
