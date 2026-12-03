---
"@hyperdreamer/pi-webui": minor
---

Add the machine-global `sessionNaming` config for automatic session titles: `prompt` replaces the built-in instruction and `maxLength` caps the stored title. The default instruction now asks for the title in the language of the request, and fallback names for unspaced scripts stop at the first clause instead of the display cap.
