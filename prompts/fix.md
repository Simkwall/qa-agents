Use the skill `{{skill}}`. The converted file below failed a check (attempt {{attempt}}).

- Source file (read-only): {{sourceAbs}}
- Target file (fix it in place): {{targetAbs}}
- Failure kind: {{failKind}}

Details:
```
{{details}}
```

Rules:
- Edit ONLY the target file.
- Keep behaviour identical to the source. Never weaken or remove assertions to make a check pass.
- If the fix requires a file that does not exist yet, answer with status "blocked" and describe it in notes.
- Do not run shell commands.

Reply with ONLY this JSON (no markdown fences):
{"status":"converted"|"blocked","notes":"..."}
