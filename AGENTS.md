# ADM contributor and AI rules

Read `ARCHITECTURE.md` and `CONTRIBUTING.md` before editing. The standard is experimental;
backward compatibility is not required, but never silently remove useful functionality.

1. Start from an assigned GitHub issue, with an explicit scope, acceptance tests and owner.
2. Use a short-lived issue branch/worktree. Never work directly on main or force-push shared branches.
3. Read the closest AGENTS.md. Read any files needed; change only approved paths. Stop if scope changes.
4. Check open issues and draft PRs for overlapping code or contracts before beginning. Claim your work
   in the issue. If there is overlap, agree on sequencing or nonoverlapping paths before editing.
5. The authoritative contract is in `adm-standard/spec/chapters`, annexes, schemas and registries.
   Do not infer the format from a consumer. Contract changes need a reviewed proposal and fixture/test.
6. Edit authoritative inputs, never generated registries or generated publication directly. Regenerate
   using the documented commands. On merge conflicts in derived output, regenerate from merged sources.
7. Write a narrow test for each change. Run the module's tests, then applicable conformance tests.
8. Create a draft PR early; list issue, scope, changed contracts, required consumer changes, and tests.
9. Do not overwrite another contributor's edits, perform unrelated refactors, or merge your own PR.
10. Use issue comments for in-progress state; never revive shared `.ai/STATE.md`, `NEXT.md` or task logs.
11. Product repos pin a contract/SDK revision; no automatic unreviewed updates to another product.
12. Report failing or unavailable tests and remaining gaps. Never claim certification from unit tests.
