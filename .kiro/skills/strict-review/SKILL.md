---
name: strict-review
description: Run the read-only reviewer agent on the current diff and report findings ranked by severity (correctness, security, per-user isolation, performance, missed edge cases). Use before closing a task or checkpoint, or when asked to review changes. Never fixes anything itself.
---

# /strict-review

1. Collect the diff: `git diff --stat` and `git diff` (plus `git status --short` for new
   untracked files; read each new file). If text follows the command
   (`/strict-review packages/ai`), limit the review to those paths.
2. Invoke the **reviewer** sub-agent (`invoke_sub_agent`, name `reviewer`). Pass it:
   - the list of changed files and the full diff (or the paths to read)
   - the task id and its acceptance criteria from the current `.kiro/specs/*/tasks.md`
   - the relevant fileMatch steering names for the touched areas
3. Show the reviewer's findings unchanged, grouped by severity:
   **Blocker** (data loss, isolation break, secret or document text leak, wrong behaviour),
   **Major** (missed edge case, missing test, budget or latency risk),
   **Minor** (clarity, naming), **Nit**.
   Each finding: file:line, what is wrong, why it matters, how to verify.
4. Do not fix anything during the review. Ask the product owner which findings to fix,
   unless a Blocker breaks a never-broken rule in `tech.md`: then say so first and propose the fix.
5. Record in the task's KIRO_LOG entry: "strict-review: N blockers, N majors; fixed: …".
