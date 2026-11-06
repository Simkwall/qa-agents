Use the skill `{{skill}}` to convert one file ({{kind}}).

- Source file (read-only): {{sourceAbs}}
- Target file (create or overwrite): {{targetAbs}}
- Source repo root: {{sourceRoot}}
- Target repo root: {{targetRoot}}

Rules:
- Create or edit ONLY the target file. Do not touch any other file in either repo.
- Look at the target repo's existing code first (base classes, fixtures, page objects, helpers) and reuse it.
  If a dependency the file needs does not exist in the target repo yet, do NOT invent it; list it under "missing" and answer with status "blocked".
- Keep class/test names, Allure IDs/labels and the number of test methods identical to the source.
- Do not run shell commands. Compilation and test runs are done by the pipeline afterwards.

When finished, reply with ONLY this JSON (no markdown fences):
{"status":"converted"|"blocked","testCount":<number>,"missing":["..."],"notes":"..."}
