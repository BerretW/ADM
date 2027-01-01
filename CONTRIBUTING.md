# Team workflow (humans and AI)

1. File an issue with one owner, declared scope (`standard`, `core`, `blender`, `studio`, `worldtile`,
   `integration`, `governance`, or `samples`), exact target paths, dependencies and acceptance tests.
2. Check active issues and draft PRs for overlap. Post a claim with intended paths and base revision;
   if overlap exists, agree on a split or wait. Ownership is a coordination rule, not a filesystem lock.
3. `git fetch origin`; create `feature/<issue>-<short-name>` from `origin/main` (or `git worktree add`).
   One worktree and issue per agent. Open a draft PR early with `Issue: #123` and `Scope: core`.
4. Implement only issue scope. Contract-first: proposal/ADR, normative chapter/schema/registry,
   then conformance vectors, then consumer implementations. Link dependent issues across repositories.
5. Use `python adm-standard/tools/build_spec.py` when editing the specification. Use the existing
   material/shader generators when modifying their source registry. Do not hand-merge generated files;
   merge source inputs first and regenerate. Run targeted local tests and all CI required for the PR.
6. Update the feature branch against main before review, resolve conflicts with the owning contributor,
   rerun tests and report evidence. Merge by squash after independent review and required CI.
7. Delete the feature branch and release the issue claim after merge. Post unfinished work in issues.

A cross-cutting change requires all affected scope names and explicit maintainer approval. New profile
or breaking format changes are allowed during development but must be intentional, recorded and tested.
Consumers update their pinned standard revision through their own PRs rather than following main.

Before enabling branch protection: have at least two eligible human reviewers; require PR, CODEOWNERS
review, up-to-date branch or merge queue, CI, no force push and no deletion on main. Set these in each
repository's GitHub settings. CODEOWNERS currently uses @BerretW as temporary owner; replace with actual
reviewers/teams when they join. Scope CI checks paths, not people or lock ownership; human review is essential.
