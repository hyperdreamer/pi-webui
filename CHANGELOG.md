# Changelog

## 1.39.0

### Minor Changes

- 31308f8: Add minimap controls to jump to the beginning or end of a session. Jumping to the beginning loads earlier history when needed.

## 1.38.0

### Minor Changes

- 09b7341: Add a Wrap lines toggle beside Copy in code and text blocks. Plain-text blocks start wrapped, and language-tagged code starts unwrapped. Each block keeps its wrapping choice as a response streams, and copying preserves the original text and line breaks.

### Patch Changes

- 9afc963: Render display LaTeX blocks correctly when they follow prose containing Markdown setext-heading patterns.
- 19a4c24: Re-resolve the active model tier when a stopped Tiered session is reopened so ladder changes take effect on the next resume.

## 1.37.0

### Minor Changes

- 1ea255b: Upgrade the supported Pi core and coding agent dependencies to the 1.12.0 release (`^1.12.0` and `>=1.12.0 <2`).

### Patch Changes

- 229a63c: Use the clearer “Economical” label for the lowest model tier in Settings.

## 1.36.2

### Minor Changes

- 8dcb126: Resize chat image previews automatically with the available chat pane while preserving their aspect ratio and natural size. Open Markdown and attached images in a shared viewer with keyboard support, Actual size and Fit to window controls, and reliable dismissal when switching images or sessions.

### Patch Changes

- Update minimatch and its compatible dependencies to resolve GHSA-p9q2-3w37-w9wr.
- b9484a0: Hide internal HTML comments in rendered chat Markdown while keeping raw HTML escaped and code examples visible.

## 1.36.1

### Patch Changes

- 9f44e4e: Bound Markdown images in chat output so they no longer occupy excessive vertical space.
- a635704: Sort archived session families by their most recent archive date and show that date in the session list.

## 1.36.0

### Minor Changes

- ec23d98: Add automatic session naming controls to Settings for the selected local or supported remote machine. Configure the title instruction and length limit for new automatic title attempts without restarting the session daemon. Existing names stay unchanged.

## 1.35.2

### Patch Changes

- 7348497: Fix progress graph detection for PM workflows without lane groups so the viewer recognizes the latest graph when topology metadata is present.

## 1.35.1

### Patch Changes

- 45b3265: Show an empty Session Graph state when linked artifacts do not contain a complete progress graph.

## 1.35.0

### Minor Changes

- a993db7: Upgrade the supported Pi core and coding agent dependencies to the 1.10.0 release (`^1.10.0` and `>=1.10.0 <2`).

## 1.34.1

### Patch Changes

- 5c0ad42: Keep recoverable session-notification refresh failures in the notification tray without leaving a stale app-wide error banner.

## 1.34.0

### Minor Changes

- 1be8375: Upgrade the supported Pi core and coding agent dependencies to the 1.8.0 release (`^1.8.0` and `>=1.8.0 <2`), and create the Pi session directory when PI WEBUI durably commits a new session's initial entries, because Pi now defers that directory until the first conversation entry.
- Update vulnerable production dependency resolutions to patched releases.

## 1.33.0

### Minor Changes

- da3c379: Add opt-in browser notifications when sessions become idle, with cross-tab duplicate prevention and click navigation to the session.
- b7ac324: Add the session-linked artifact capability and Progress graph Activity Rail plugin.
- e7c02e3: Add the machine-global `sessionNaming` config for automatic session titles: `prompt` replaces the built-in instruction, and `maxLength` caps model-generated titles and plain-text fallback names (Relay handoff names keep their own fixed budget). The default instruction now asks for the title in the language of the request, and fallback names for unspaced scripts are cut at the first CJK clause mark instead of the display cap. A malformed `sessionNaming` subtree is reported in the session daemon log and ignored instead of blocking config loading, while an explicit config write with an invalid value is rejected.

### Patch Changes

- d97cf55: Fix restoring sessions archived before their first assistant response when a delayed title or metadata update finishes afterward. Move leftover headerless metadata files into quarantine so they stop blocking restore or appearing as invalid sessions during startup backfill.
- 831ba99: Open browser notification targets reliably while their machine runtime is being refreshed.
- a9059b1: Keep inline math aligned and flowing with surrounding message text.
- 789edef: Show the Session Graph activity only when the Project Manager skill is discovered, and mark a currently available graph with a theme-aware dot.
- 1ae00bb: Recognize linked local files in paths containing spaces and preserve literal filename delimiters through artifact reads. Retire stale artifact work when a session socket retries, accept omitted artifact media metadata, and align graph classification, verification, and unreadable-artifact messages with the session-link contract.

## 1.32.0

### Minor Changes

- bd3a9cc: View and dismiss the selected session's notifications from the Activity Rail. The bell opens a desktop flyout or a full-screen sheet on smaller screens. Read the [selected-session notification guide](https://github.com/hyperdreamer/pi-webui/blob/main/docs/navigation-panel.md#selected-session-notifications) for availability, retry, and dismissal details.

## 1.31.0

### Minor Changes

- 6e54fcf: Upgrade the supported Pi core and coding agent dependencies to the 1.5.2 patch release (`^1.5.2` and `>=1.5.2 <2`).
- 5f5d239: Open local file links in session transcripts as read-only previews for HTML, SVG, PDF, images, and text, including files on remote machines.

  Reject cross-origin browser actions and WebSocket connections, and add the machine-global `allowedOrigins` setting for reverse proxies that rewrite the public origin. Restart the web/API process and manually restart the session daemon after updating to activate the protection.

## 1.30.0

### Minor Changes

- cc7cd92: Upgrade the supported Pi core and coding agent dependencies to the 1.5.0 series (`^1.5.0` and `>=1.5.0 <2`). Full-history export now serves Pi's iterative HTML viewer directly instead of patching its recursive tree helpers, so long sessions keep exporting and rendering.

### Patch Changes

- 69690b1: Remove the vulnerable `glob@13` and `minimatch@10` releases from the static-file server dependency path by overriding them to `glob@^14.0.3` and `minimatch@^11.0.4`. Wildcard static file serving behaves identically, and `npm audit` is now clean for both the production and the development dependency trees.

## 1.29.0

### Minor Changes

- 5756ce4: Add configurable remote request patience, session-list progress and Retry/Raise limit controls, machine editing, and bounded background reads.

## 1.28.4

### Patch Changes

- Override the transitive `undici` dependency of the Pi development tooling to a patched release, clearing eight advisories from the development dependency tree. The production dependency tree and the published package are unaffected.
- 119a997: Fix automatic session titles by rejecting incomplete or unusable model output and cleaning fallback names.

## 1.28.3

### Patch Changes

- 039b23f: Update Fastify and its transitive `fast-uri` resolutions to patched releases, clearing a low-severity and a moderate-severity advisory from the production dependency tree.
- 5dacec9: Prevent the session list from jumping back to the selected session during background refreshes while preserving reveals when the selected row appears or moves.

## 1.28.2

### Patch Changes

- 12305b8: Repair missing execute permission on node-pty's macOS spawn helper before starting or continuing terminals, preventing terminal startup failures after installation. Report an actionable error when installation permissions prevent repair.
- 36872f8: Preserve the workspace list scroll position during background refreshes while still revealing newly selected workspaces, selections that become visible after loading or expanding the list, and selections revealed once a collapsed or compact navigation panel becomes visible again.

## 1.28.1

### Patch Changes

- e3be3c3: Fix archived sessions sometimes reappearing as unreadable one-line session files when automatic title generation finished after archiving, which could leave permanent session-search errors.

## 1.28.0

### Minor Changes

- 0463136: Upgrade the supported Pi core and coding agent dependencies to the 1.4.0 series (`^1.4.0` and `>=1.4.0 <2`).

## 1.27.3

### Patch Changes

- 2936946: Fix remote session pinning and unpinning, Force Cleanup, and project usage statistics failing with "API route not found".

## 1.27.2

### Patch Changes

- 41d4ab7: Restore available image attachments when editing a message from the chat history, with notices for images that could not be restored or were omitted at the attachment limit.

## 1.27.1

### Patch Changes

- 50b6f19: Keep session and subsession lists synchronized across browser clients after creation, archiving, restoration, deletion, and reconnects without a manual refresh. Reconnect live updates when another client restores the selected archived session, and retain memory-only session recovery until persistence is confirmed, including after shell commands.

## 1.27.0

### Minor Changes

- 9b1363a: Update supported Pi core and coding agent dependencies and peerDependencies to `1.3.0` series (`^1.3.0` and `>=1.3.0 <2`).

## 1.26.2

### Patch Changes

- badf4b0: Show known HTTP status codes on failed model responses and preserve them in saved session history.

## 1.26.1

### Patch Changes

- 9a71c7e: Keep the navigation header readable by raising its minimum column width to 324px while retaining the 340px default. Hide the visual version label in narrow headers and replace cramped machine health words with status dots while keeping machine names and health text accessible. Move installed-app reload controls from the navigation header to the Activity Rail, with context-bar access in smaller layouts.

## 1.26.0

### Minor Changes

- 1cab873: Remember the last opened Files preview and its top visible text line separately for each machine, project, and workspace within a browser tab. Restore the file and expand its parent folders when returning or reloading, with explicit file links taking priority. Add Collapse all to fold the file tree without closing or moving the current preview.

### Patch Changes

- c02f385: Keep pending folder expansions working when another folder is collapsed in the Files panel.

## 1.25.0

### Minor Changes

- 26a3a1b: Update supported Pi core and coding agent dependencies and peerDependencies to `1.2.0` series (`^1.2.0` and `>=1.2.0 <2`).

### Patch Changes

- 248afaa: Correct the documented Pi Coding Agent requirement in the README, installation guide, and landing page so setup instructions match the supported `>=1.2.0 <2` peer range.
- cd604e6: Keep a session's model selection session-level. **Edit from here** and the session-tree navigator
  no longer change which model a session uses, and reopening a session restores the newest model and
  thinking level recorded anywhere in its transcript instead of the active branch's value. A recorded
  model that is unavailable or a recorded thinking level the model does not support now blocks prompts
  with a visible `MODEL_POLICY_BLOCKED` reason, which clears on the next reopen once the selection
  resolves again, or immediately through an explicit policy update. This fix lives in the session
  daemon: restart `pi-webui-sessiond.service` for it to take effect.

## 1.24.1

### Patch Changes

- 352d9c9: Keep browser plugins' view of the selected session's extension entries consistent when reads overlap or a session reconnects, and keep entry ordering stable when a stopped session is reopened.

  Restart `pi-webui-sessiond.service` manually after upgrading (`systemctl --user restart pi-webui-sessiond.service`), including on each upgraded remote machine. Until that restart, an updated UI can show only newly arriving entries for the selected session, because it rejects the older session daemon's response instead of applying it without read ordering.

## 1.24.0

### Minor Changes

- bef6117: Add an explicit "Only use session model" Context utility routing mode. When `utilityModels.context`
  is `"session"`, compaction uses the active session model and thinking level directly and attempts
  neither the configured Context model nor Lightweight; unset and fixed Context routing are unchanged.
  The choice appears in **Settings → Utility models** when the selected machine reports utility-model
  settings contract version 3, and older clients or runtimes keep their current editor. Installing this
  feature requires one manual `pi-webui-sessiond.service` restart
  (`systemctl --user restart pi-webui-sessiond.service`) because the resolver short-circuit and the
  compaction handler live in the long-lived, non-autoreloading session daemon.
- 0a9dfd1: Let browser plugins read the selected session's extension entries.

  Pi extensions persist their own state as `custom` session entries, and Pi keeps those entries out of the model context. PI WEBUI dropped them from the conversation projection and provided no plugin access to them, so a plugin had no way to render state owned by an extension.

  - add `GET /api/sessions/:sessionId/extension-entries` on the session daemon and web/API layers
  - forward each newly appended extension entry to the browser as a `session.extensionEntry` realtime event
  - expose the selected session's entries as `state.sessionExtensionEntries` for plugin contributions, with a `sessionExtensionEntries` host capability for feature detection
  - bound the forwarded list, and set `dataOmitted` on an entry whose payload exceeded the limit

  Additive: existing plugins are unaffected and `data` remains opaque to PI WEBUI.

## 1.23.0

### Minor Changes

- b40ecd9: Update supported Pi core and coding agent dependencies and peerDependencies to `1.0.4` series (`^1.0.4` and `>=1.0.4 <2`).
- bbf9178: Add a `sessiond` config-file section for the session daemon listener. `sessiond.host` and `sessiond.port` configure the daemon bind address and `sessiond.url` configures the web/API dial target; `PI_WEBUI_SESSIOND_HOST`, `PI_WEBUI_SESSIOND_PORT`, and `PI_WEBUI_SESSIOND_URL` still take precedence, and an absent port still means the unix socket. Settings shows the effective listener and whether the running daemon matches it.

  Behavior change: an empty or whitespace-only session daemon host now means "absent" and binds `127.0.0.1` instead of the wildcard address. Set `sessiond.host` (or `PI_WEBUI_SESSIOND_HOST`) to `0.0.0.0` explicitly for a wildcard bind.

### Patch Changes

- ac49dc3: Update dependencies to remediate npm audit findings: Fastify and fast-uri security patches in the production tree, plus smol-toml, source-map-js, and Changesets CLI patches in the development tree.

## 1.22.0

### Minor Changes

- 4366fef: Update supported Pi core and coding agent dependencies and peerDependencies to `1.0.2` series (`^1.0.2` and `>=1.0.2 <2`).

## 1.21.0

### Minor Changes

- 1c28db2: Start SESSIONS `+` sessions on the configured lightweight utility model when the remembered model policy cannot resolve, remember that substitution, and surface it with a pre-start warning when available plus a notice naming the model actually used.

### Patch Changes

- af7f327: Refresh the model policy catalog after saving models in Settings so a newly added model can be selected in the current session without reloading the page.

## 1.20.0

### Minor Changes

- 7335a5f: Enable the tracked-subsession tools (`spawn_subsession`, `list_subsessions`, `check_subsession`, `read_subsession`, `yield_to_subsessions`) and the paired `get_model_policy` tool by default. The `subsessions` session-daemon setting now defaults to `true`; disable it with `subsessions: false` or `PI_WEBUI_SUBSESSIONS=0`. The new default applies after the session daemon on each machine restarts.

### Patch Changes

- b5d85e0: Keep PI WEBUI's session accounting and history in step with Pi 0.87: project usage totals now include Pi's standalone `usage` entries (such as prompt-cache warming), the session tree labels the new `context-edit`, `usage`, and `system` entry kinds, and Pi's transcript-backed system prompt and tool updates stay out of the conversation view like they do in Pi's own chat.
- b5d85e0: Upgrade the supported Pi Coding Agent package set to the 0.87.x release series (`0.87.1`).

## 1.19.1

### Patch Changes

- e932382: Fix collapsed event groups so their bottom corners close cleanly in every theme instead of letting the summary separator leak past the rounded container border.

## 1.19.0

### Minor Changes

- 956dd5c: Add optional per-model TPM and RPM rate limits. Set them per model in **Models → Model configuration → Rate limits**; PI WEBUI queues calls in FIFO order over a rolling 60-second window and charges actual reported terminal tokens. Installing this change requires one manual `pi-webui-sessiond.service` restart.

## 1.18.9

### Patch Changes

- 8410786: Keep the Workspace Tasks panel responsive while sessions stream.

## 1.18.8

### Patch Changes

- d22cf9f: Keep browser tabs responsive during long streaming sessions by no longer broadcasting workspace activity for every streamed token.
- d22cf9f: Update server and tooling dependencies to remediate npm audit findings, including a Fastify security update and patched fast-uri, js-yaml, smol-toml, Vitest, and XML parser versions.

## 1.18.7

### Patch Changes

- a86f1be: Fix voice input transcript polishing failures with thinking models by removing the 512-token cap and suppressing reasoning during polishing.

## 1.18.6

### Patch Changes

- Upgrade the supported Pi Coding Agent package set to the 0.85.x release series (`0.85.1`).

## 1.18.5

### Patch Changes

- Upgrade the supported Pi Coding Agent package set to the 0.84.4 patch release.

## 1.18.4

### Patch Changes

- c73fb80: Upgrade LaTeX math rendering to MathJax for cleaner typography, including proper glyphs for negated relation symbols such as `\notin`.

## 1.18.3

### Patch Changes

- a32bbfe: Upgrade the supported Pi Coding Agent package set to the 0.84.3 patch release.

## 1.18.2

### Patch Changes

- 9e38363: Fix voice transcript polishing responses being returned with an empty body.

## 1.18.1

### Patch Changes

- a51461a: Prevent session notification dismissal from failing when the browser request is cancelled.

## 1.18.0

### Minor Changes

- 6ff3b4c: Expose transcript-polishing controls with bounded request behavior, original-transcript fallback, and documented lightweight utility-model processing.

### Patch Changes

- c84ac36: Bound speech-polishing provider requests so they finish before the HTTP route deadline.

## 1.17.0

### Minor Changes

- 4880746: Render plain-text LaTeX equations in formatted conversation messages.

### Patch Changes

- 75e3656: Render all LaTeX formulas in a formatted message that fit the existing safety budgets, instead of stopping after eight formulas.

## 1.16.0

### Minor Changes

- 79ba601: Add machine-global Workspace Tasks with scope-aware browsing and editing, workspace-rooted Project catalogs for independent Git worktrees, and guarded promotion/demotion recovery without claiming atomic protection from arbitrary external writers.

## 1.15.2

### Patch Changes

- e8658b2: Upgrade the supported Pi Coding Agent package set to the 0.84.2 patch release.

## 1.15.1

### Patch Changes

- 4bf9291: Automatically dismiss transient speech-input errors after five seconds.

## 1.15.0

### Minor Changes

- 363c1c1: Add browser Add, Edit, Delete, and invalid-text Reset controls for Workspace Tasks. Saves preserve supported task values and order, refuse best-effort stale edits without merging, and run multiline scripts as one terminal command.

### Patch Changes

- 4f7ea60: Show active projects above inactive entries in Recent Projects while preserving each group's history order.

## 1.14.1

### Patch Changes

- 42d083b: Allow Stop to cancel manual and automatic session compaction so a stuck compaction no longer blocks the session.

## 1.14.0

### Minor Changes

- a40ae23: Add browser and OpenAI-compatible cloud dictation to prompt composers, with gateway-scoped provider and language settings and redacted Pi-compatible credential sources.

## 1.13.1

### Patch Changes

- 3613ccd: Polish Project History entries with balanced side spacing and an inline remove action that stays hidden until hover or focus.

## 1.13.0

### Minor Changes

- ce3ee7b: Add local-gateway OS text-to-speech controls for assistant replies, including OS voice/rate settings.

## 1.12.4

### Minor Changes

- aef1cd8: Add confirmed removal controls for open and Closed Recent Projects entries. Removed open projects stay registered and return to history after future meaningful work.

### Patch Changes

- 28de6cf: Use xterm palette color 75 for the E-Ink Color Paper accent color, including user-message labels.

## 1.12.3

### Patch Changes

- a78620c: Restore the closed-project dialog so recent-project entries can be removed from history.

## 1.12.2

### Patch Changes

- b9472e3: Use the xterm color 225 (`#FFD7FF`) for the E-Ink Color Paper theme's viewport handle.

## 1.12.1

### Patch Changes

- 5109b7d: Reduce browser main-thread work while switching quickly between projects, workspaces, and sessions. Selecting something new now cancels the previous selection's unfinished loading, timestamp-only activity heartbeats no longer redraw the app, completed transcript normalization is reused in memory, and long transcripts initially render a bounded recent window. Scrolling upward progressively reveals already-loaded history before requesting another server page, while large live event groups keep only their latest activity expanded until you choose to show everything.

## 1.12.0

### Minor Changes

- bd4c33d: Add a Recent Projects tab to the workspace panel. It lists the projects you have most recently registered or worked in on the selected machine, keeps up to 20 of them across restarts, and stays available when no workspace is selected. Selecting an entry whose project is no longer registered offers to reopen it or remove it from the history.

## 1.11.6

### Patch Changes

- 9dfe5a4: Stop long streaming responses from freezing the browser tab. A very long in-progress answer is now shown as line-preserving plain text while it streams, then rendered as full Markdown the moment the response completes. Previously every streamed update re-parsed and rebuilt the whole growing answer, so a long response could saturate the main thread and leave the tab unresponsive.

## 1.11.5

### Patch Changes

- da9aad8: Avoid rebuilding session activity indexes for every row when rendering large session lists.
- b83c921: Place project hierarchy markers before disclosure controls and align descendant guides with their parent controls.
- 3cc7ba2: Keep unsubmitted prompt attachments with the session they were added to, so switching sessions no longer shows another session's pending files.

## 1.11.4

### Patch Changes

- c496db2: Show registered project directories as an expandable hierarchy in the Projects sidebar and the expanded project browser. A project added inside another project's folder now appears as a subproject of its nearest registered parent, with expand and collapse controls, and project families are grouped visually like parent and child sessions. Project action menus gained "Close with subprojects" for closing a project together with everything registered beneath it, which only removes them from PI WEBUI and never changes the folders on disk.
- 08e5ee1: Show session and project families with a neutral hierarchy frame instead of the error-red border, add a guide rail that groups a nested session with its children, and fall back to a custom theme's `--pi-border` when its hierarchy border token is missing.
- aca62a2: Upgrade the supported Pi Coding Agent package set to the 0.84.x release series.
- d9a7248: Keep the browser responsive after long idle periods by bounding per-connection
  WebSocket event queues on the server. A tab that stops reading events is now
  disconnected and reconnected with fresh state instead of replaying hours of
  accumulated updates, which could freeze the tab when returning to it or when
  switching to a busy project or session. Terminal panes now reconnect automatically
  after an unexpected socket close.

## 1.11.3

### Patch Changes

- 11e5b02: Write `projects.json` atomically so an interrupted write can no longer leave the project list unreadable. Project routes now report a genuine server or filesystem failure as a 500 instead of misreporting it as "Project not found".
- 74f70f8: Pin projects to keep them at the top of the Projects list. Pinned projects sort above unpinned ones, and projects with running sessions or terminals stay first within each group. Pin and unpin from the star on a project row or from the row's actions menu, in both the sidebar and the expanded project browser. The expanded session browser also gained the pin toggle it was missing.
- ef4d550: Preserve project registry writes through nested relative symlink targets, and keep project pin/unpin order authoritative across overlapping requests and machine reselection.
- 925ca78: Add a read-only Learned Skills Activity Rail view for reviewing global and project skills generated by compatible Pi packages, and resolve Hermes project memory correctly across linked Git worktrees.

## 1.11.2

### Patch Changes

- 8444457: Add a project Statistics view reporting total input, output, cache read, cache write, and cost for a project, including usage from archived sessions and removed worktrees.
- 64a2ef4: Selecting a model in the Model tiers and Utility models settings panels now opens a searchable, provider-grouped dialog instead of a long dropdown. Thinking-level selection in those panels is unchanged.

## 1.11.1

### Patch Changes

- 1bbd699: Make Model tiers and Utility models setup visible in the README quick start.
- c13242d: Saving the model tier ladder now updates the composer's tier choices without reloading the browser tab.

## 1.11.0

### Patch Changes

- 2175ed9: Add supported thinking-level selection to Utility models settings for automatic titles, branch summaries, and compaction without changing the active session model or thinking state.
- 208c694: Fix the Sessions + button so it can start a new session while another session is selected.
- 24c3f7c: Restore each workspace's last confirmed model policy from a session created through SESSIONS +, including Exact model/thinking and Tiered tier selections.

## 1.11.0-beta.10

### Patch Changes

- 2175ed9: Add Utility models settings so automatic titles, branch summaries, and compaction can use separate configured models without changing the active session model.
- f0c0897: Refresh the desktop documentation screenshot with a four-state PI WEBUI collage.
- 207780f: Add persistent drag ordering for selected sessions in the Sessions sidebar, with the selected row's handle placed inside the content area immediately before the menu.

## 1.11.0-beta.9

### Patch Changes

- 84ce66a: Make session-family expand and collapse controls easier to click in both session views.
- e9558a9: Fix the new-session screen closing when a starter action fails. A refused or failed start, and a failed load or save of a workspace's model defaults, now report themselves without unmounting the composer and model controls needed to retry, and a refused start's reason is visible whether or not a session is selected in that workspace.

## 1.11.0-beta.8

### Patch Changes

- 8c86db9: Stop the browser tab from stalling when switching between several long sessions. Rendered message HTML is now retained for a realistic multi-session working set and keeps whichever transcripts are actually in use, instead of discarding them and re-rendering from scratch on every switch.

## 1.11.0-beta.7

### Patch Changes

- 9141cf3: Add a `get_model_policy` tool for sessions that can dispatch tracked subsessions. It is zero-parameter and read-only: it reports the session's policy mode, the model tuple in force, what the next request resolves to, tier ladder validity, and the tracked-dispatch contract, without mutating policy or returning credentials. A dispatching agent can now confirm that tier dispatch is trustworthy before spawning children, instead of discovering an unresolvable rung partway through a run. It is registered only alongside the subsession tools, since verifying tier binding is meaningless where nothing can dispatch.
- 8494cef: Render deterministic SDD prompts with a clear `Model tier: <tier>` label instead of command-like `/tier-*` text. Model selection still uses only `spawn_subsession`'s typed `tier` field, while both the controller and session daemon continue rejecting a label that disagrees with that field.
- 65cf68d: Remember each workspace's last selected Exact or Tiered starter mode and tier on its target machine.
- e780f75: Fix browser tab freezes when switching rapidly between busy sessions. The recovery-refetch rate limit is no longer reset by a session change, and a session flooding events while a switch is still loading no longer applies that backlog in one blocking update.

## 1.11.0-beta.6

### Patch Changes

- 31bd51c: Session model policy is now three cascading composer controls instead of a
  popover form. The mode pill offers Exact or Tiered; Tiered picks a tier and
  applies at once; Exact opens the searchable model picker and a thinking-level
  menu limited to the levels that model supports. A machine with no configured
  model shows the controls unset with an explanation instead of hiding them.
- 2f2537c: Add the E-Ink Color Paper theme for color e-ink monitors. It keeps a pure-white page background and uses saturated fills that stay legible on panels that desaturate ordinary tints.
- 9da335d: The composer thinking-level control shows a bar gauge again instead of the
  level name, so the action row keeps a fixed width as the level changes and
  matches sessions without a model policy. The gauge fills to the current
  level's rank among the levels the selected model offers, and the level name
  stays available in the tooltip and to screen readers. Level names, cost
  hints, and unsupported markers remain spelled out inside the menu.

  Presentation order now follows pi's own thinking-level list, so `max` sorts
  after `xhigh` instead of being treated as an unknown level.

- 7e358ad: Upgrade the supported Pi Coding Agent package set to the 0.83.x release series.

## 1.11.0-beta.5

### Patch Changes

- 644174b: Stop global keyboard shortcuts from firing while the Actions palette is open. Pressing a bound shortcut such as the settings shortcut no longer opens a dialog underneath the still-open palette, and multi-key sequences no longer swallow keystrokes meant for the palette's search box. The palette keeps its own Escape, arrow, and Enter handling.
- 64bb1c0: Add persistent Exact and Tiered model-policy controls to session composers with validated model and thinking-level application.
- 30e33d0: Add `pi-webui install-extra` for the two opt-in agent skills PI WEBUI now ships: deterministic plan authoring and subagent-driven plan execution. The command explains what it will replace, asks for confirmation, and supports `--dry-run` and `--yes`. It backs up any existing `writing-plans` and `subagent-driven-development` skills plus the skill lock file to a timestamped directory and prints the restore command, carries forward the helper scripts the controller composes with, and removes the stale lock entries that would otherwise let an updater overwrite the installed skills. See `docs/optional-skills.md`.
- ef4b7b0: Document the two opt-in agent skills the repository carries as source, for deterministic plan authoring and subagent-driven plan execution. A new `docs/optional-skills.md` covers requirements, installation, verification, and what to preserve when replacing the upstream skills of the same purpose; the README links to it. Neither skill ships in the published package, so this changes documentation only.

## 1.11.0-beta.4

### Patch Changes

- f448f0d: Keep the Actions palette open after running an action, so toggles and refreshes such as Hide Terminal Tab or Refresh Files can be run several times without reopening it. The palette still closes for actions that move keyboard focus, switch the visible view, or open a dialog, and closes as before with the × button or Escape.
- d246c42: Fix the browser tab freezing during a surge of concurrent live tool events. Updates from several tools running at once are now coalesced per tool call, so the client no longer mistakes normal concurrency for overload and stops repeatedly refetching the whole session. Recovery refetches are also rate-limited and transcript cache writes are batched.

## 1.11.0-beta.3

### Patch Changes

- d1b2b30: Stop the browser tab from freezing when scrolling quickly through a long conversation. Scrolling no longer re-renders the whole transcript on every scroll event, and the per-frame layout measurement that grew with conversation length has been removed.

## 1.11.0-beta.2

### Patch Changes

- 819360c: Persist the existing Terminal and Info tab visibility choices across PI WEBUI restarts.
- a7cd71a: Fix browser tabs freezing when a provider streams output very quickly. Streamed text, thinking, shell, and tool-update events are now merged before the transcript is rebuilt, live streaming text no longer fills the markdown render cache with every partial response, and rapid session status/activity updates are coalesced before they are sent to the browser.

## 1.11.0-beta.1

### Patch Changes

- Add a Settings → Model tiers page for editing the six-tier model/thinking ladder used by tracked child sessions, with live validation against the selected machine's available models and thinking levels.
- 0b53a10: Add plugin-contributed Activity Rail activities with responsive dialog access, and move bundled Memory from the workspace tab to the Activity Rail.

## 1.10.7

### Patch Changes

- 9dab752: Bind tracked child sessions to typed machine model tiers, including the configured thinking level, instead of relying on prompt text for model selection.
- 7c271bc: Show Steered and Follow-up queues separately and add individual and aggregate copy controls for queued messages.

## 1.10.6

### Patch Changes

- 784cd90: Keep the Workspace Tasks plugin's **Open Terminal** command working when the Terminal tab is hidden.

## 1.10.5

### Patch Changes

- 9bb74e7: Reduce the passive npm release-check cache window to 15 minutes so active PI WEBUI clients discover available updates sooner.

## 1.10.4

### Patch Changes

- 6d991c1: Keep Workspace Memory sections expanded during live updates and avoid unnecessary panel redraws.

## 1.10.3

### Patch Changes

- 9088561: Keep live worktree and spawned-session discovery from reverting to stale project topology while a project load is pending.
- c2f1002: Keep the legacy project-memory endpoint available when global memory files cannot be read.
- 7e007b7: Show agent-created worktrees and their spawned sessions in the sidebar without requiring a browser refresh or project switch.
- 0b0c1b6: Show the effective global and project memory entry count on the Memory workspace tab.
- 145e1ea: Add inline session search in the sidebar and a compact broom control for session cleanup.

## 1.10.2

### Patch Changes

- f2cc3e4: Show the conversation minimap rail even when content fits in the viewport, so it remains visible at all times.

## 1.10.1

### Patch Changes

- f7e3f52: Fold linked session groups by default while keeping the active session visible.
- 11c0fe7: Start workspace-memory groups collapsed and show their disclosure state with chevrons.
- a47be80: Add a Rename action to session action menus.
- ecb9013: Add a project-scoped Sessions browser with distinct direct, descendant, and attention activity markers.
- 67bdef8: Group public IPv4 and IPv6 addresses into WAN subsections in System Info.

## 1.10.0

### Patch Changes

- 796b5a5: Improve the Memory workspace tab with a brain icon and collapsible global and project-specific memory groups.

## 1.9.1

### Patch Changes

- 29a7e94: Fix model discovery for Anthropic custom providers configured with root-style base URLs.
- 6e89618: Preserve selected API formats and model IDs when switching between configuration views or after fetching a provider's model catalog.

## 1.9.0

### Patch Changes

- 07e39e1: Show projects with live session or terminal activity first in the Projects list.
- b9f3560: Add an expanded Projects browser with full paths and live filtering.
- 84ad204: Remove the Browser Activity Rail panel and browser API. Use a normal browser for web browsing.

## 1.8.1

### Patch Changes

- Update the embedded Pi runtime and supported Pi Coding Agent range to 0.82.1.

## 1.8.0

### Patch Changes

- 5dc391f: Add a Compact control to the chat composer for manually summarizing session context.
- ff56a22: Allow pinned sessions to be unpinned directly from their star icon, with a button-like enlarged hover state and unpin hint.
- 0b8fe92: Group related sessions across project workspaces, with expandable parent rows and direct navigation to linked workspaces.
- 922e7d5: Dismiss session, project, and workspace action menus when clicking elsewhere in their lists.
- e7878a8: Refresh System Info memory and network rates independently while the Info tab is active, improve rate display, and avoid reloading unchanged machines.
- 67fbb2e: Place terminal modal appearance controls beside the Terminal title.
- 67fbb2e: Add maximize and restore controls to the terminal window.
- 67fbb2e: Make terminal shell close controls easier to target and accessible by keyboard.

## 1.7.0

### Patch Changes

- 7e79d3e: Display chat skill cards with a blue visual treatment.
- d530da5: Move System Info into the reorderable Activity Rail and keep Settings pinned at the bottom for consistent access.
- 16780cd: Clarify Browser as a lightweight embedded viewer and add a fail-closed remote-browser capability foundation. Arbitrary-site remote browsing remains unavailable until its isolated runtime security prerequisites are deployed.
- 98e139d: Add a destructive "Force Cleanup" button to the Clean up sessions dialog that permanently deletes all archived sessions regardless of age or cleanup settings, with a clear warning before execution.
- 3098d6a: Add **Edit from here** and **New session** actions to user messages, so you can revise a prior prompt in place or start an independent session from it.

## 1.6.0

### Patch Changes

- 7efd8aa: Show the current PI WEBUI version beside the sidebar application name.
- 9f8b9f2: Add an Activity Rail Browser with tabs, address navigation, reload, resizable window controls, and page zoom.
- 8bf61a4: Replace the Activity Rail File Manager with Git Update Manager for reviewing staged and unstaged workspace changes, highlighted diffs, and a changed-file count badge.
- cfc0279: Allow users to rearrange Activity Rail icons via drag-and-drop. The customized order persists across page reloads and the system info icon is always pinned at the bottom.

## 1.5.1

### Patch Changes

- Add a theme icon to the activity rail.
- Switch theme button from dark/light toggle to a palette icon.

## 1.5.0

### Patch Changes

- 8851af0: Add a workspace system-info panel with application versions, environment, hardware, network addresses, and live upload/download transfer rates.
- d16cde5: Keep minimap previews above session history and show every message preview while hovering the conversation navigator.

## 1.4.1

### Patch Changes

- 68e4c89: Refresh the sidebar wordmark with a prominent π symbol and WebUI capitalization.
- d02208f: Show the latest reachable Git tag in the workspace Git summary.

## 1.4.0

### Patch Changes

- d47359b: Add a Full history sidebar control that opens Pi session exports inside the app.

## 1.3.0

### Patch Changes

- d978088: Add a sidebar control for viewing the current session's resolved system prompt.

  Update the static-file server dependency to remediate URL-path authorization-bypass vulnerabilities.

## 1.2.0

- Add a desktop activity rail terminal launcher with an active-shell badge and a large translucent terminal modal that remembers font-size and opacity preferences.
- Make the sidebar terminal window movable and resizable with mouse drag controls.

## 1.1.0

- Add hover summaries and a detailed session-information popover to the chat usage badge.
