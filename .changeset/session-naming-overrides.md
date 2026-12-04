---
"@hyperdreamer/pi-webui": minor
---

Add the machine-global `sessionNaming` config for automatic session titles: `prompt` replaces the built-in instruction, and `maxLength` caps model-generated titles and plain-text fallback names (Relay handoff names keep their own fixed budget). The default instruction now asks for the title in the language of the request, and fallback names for unspaced scripts are cut at the first CJK clause mark instead of the display cap. A malformed `sessionNaming` subtree is reported in the session daemon log and ignored instead of blocking config loading, while an explicit config write with an invalid value is rejected.
