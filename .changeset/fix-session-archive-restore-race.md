---
"@hyperdreamer/pi-webui": patch
---

Fix restoring sessions archived before their first assistant response when a delayed title or metadata update finishes afterward. Move leftover headerless metadata files into quarantine so they stop blocking restore or appearing as invalid sessions during startup backfill.
