# Watching an agent edit a Google file in Nautilus

Investigation and proposed first release

A user selects a private Google Doc in room chat, chooses their agent and asks it to rewrite the opening paragraph. A panel beside chat follows the paragraph, highlights the proposed replacement, then shows what Google actually saved. The original stays in Drive. The agent acts under the user's Google account. Nautilus identifies the agent in its own timeline.

## Production access for external agents

Google's [usage policy](https://developers.google.com/workspace/guides/quota-usage-tiers) requires external AI agents accessing Workspace data to use Workspace MCP servers or gwscli starting February 1, 2027. Plan for this if Nautilus serves external users. Enable the [Docs MCP service](https://developers.google.com/workspace/docs/api/guides/configure-mcp-server) alongside Docs API. Verify tool availability, OAuth scope support, Google approval prompts and revision checks before implementing writes. The direct REST steps below describe an internal prototype. Do not assume the same operations or permissions are available through MCP.

From April 1, 2027, budget for 5,000 Standard Tier MCP requests per day per project per product. Queue or pause at the limit. Check [Scaled Tier pricing](https://developers.google.com/workspace/guides/quota-pricing) before opting in, as Drive MCP bills from the first successful billable operation on that tier.

## Viewing options

| Approach | What the user sees | Recommendation |
| --- | --- | --- |
| Nautilus panel backed by Google APIs | The current section, proposed diff, review state and confirmed text | Default. Follow the agent by section, allow pause and resume, and label the view as an excerpt. |
| Google iframe | Google documents [embedding a published file](https://support.google.com/docs/answer/183965?hl=en). Publication can expand access and updates can take minutes. | Never publish to enable viewing. Test private preview separately if desired. No documented general-purpose private editor embed surfaced in this review. |
| Open in Google | Full layout and native collaboration in a separate tab via [Drive webViewLink](https://developers.google.com/workspace/drive/api/reference/rest/v3/files) | Always offer this alongside the panel. |

The API gives us operations and results. It does not supply a visible agent cursor. Highlight the passage the agent is targeting and stream meaningful steps. Avoid character-by-character writes. If semantic embeddings are wanted for search later, scope them to the same grants and retention rules. They are unnecessary for watching edits.

## First end-to-end test

1. Add a separate Connect Google action using [server-side OAuth](https://developers.google.com/identity/protocols/oauth2/web-server) and [Google Picker](https://developers.google.com/workspace/drive/picker/guides/overview) with [drive.file](https://developers.google.com/workspace/drive/api/guides/api-specific-auth). Use a test Cloud project with Picker, Drive and Docs APIs enabled. Bind OAuth state to the signed-in user. Keep refresh tokens encrypted server-side if offline access is needed. Give Picker only a short-lived access token.
2. Link the picked ID privately to the user, organization, room and connection. Bind an explicit subset to each run. Verify the file type and permissions through Drive. The OAuth grant can cover previously selected files, so reject IDs outside the run even if Google would allow them. Never treat room membership as Google access. Leave local file selection, uploads and saved room versions untouched.
3. In the [room tool backend](../apps/server/src/agent_interface/room-skills.ts), add separate Google tools using the authenticated identity and existing ownership checks. Existing edit tools expect Univer snapshots. Keep Google IDs and revisions separate. Start with [documents.get](https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/get) with includeTabsContent enabled. Select one ordinary paragraph by tab and range. Exclude tables, suggestions and unsupported rich content from writes initially. Ask mode stays read-only.
4. Have the [moderator](../apps/server/src/room-moderator.ts) receive a proposed change, independently [review](../apps/server/src/edit-review.ts) the exact operations and request user approval for the first prototype. Bind approval to file, revision and operation digest. Validate ranges server-side using Google's UTF-16 indices. Keep tokens and arbitrary Google requests out of model tools.
5. Recheck access and send one [Docs batchUpdate](https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/batchUpdate) with writeControl.requiredRevisionId. A collaborator can edit outside the room lock. On a stale revision, fetch again, recompute and repeat review. Record a per-operation receipt. If a response is lost, reconcile against the current text before retrying and surface uncertainty if ambiguous.
6. Extend the private run stream into the [room workspace](../apps/web/components/room/room-workspace.tsx). Send ordered events keyed by run and operation for reading, proposed, awaiting approval, applying, verified and blocked. After a successful write, fetch the affected content again. Distinguish a successful write with a pending refresh from a failed write. On reconnect, restore status and reauthorize before fetching the excerpt. This follows agent work, not every collaborator keystroke.

Keep document bodies and diffs out of shared broadcasts, persistent diagnostics, knowledge indexing and default activity history. Treat file text as untrusted input. Before rollout, review model-provider processing, disclosure, consent and deletion against [Google Workspace data policy](https://developers.google.com/workspace/workspace-api-user-data-developer-policy). Disconnect should revoke credentials, stop pending work and clear private caches.

## Further file types

- [Sheets](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/batchUpdate) can show a grid with highlighted ranges. Start with reads and writes to a new output sheet. Sheets lacks the Docs revision guard. A pre-write comparison alone leaves a race for existing cells.
- [Slides](https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations/batchUpdate) supports revision checks. Show a slide preview and highlight changed text by object ID.
- [Other Drive files](https://developers.google.com/workspace/drive/api/guides/manage-downloads) need format-specific handling. Start with permission-checked previews for PDFs and images. Offer explicit creation of a separate Google file for supported Office conversions and preserve the original.

## Acceptance checks

Use two Google accounts and two room members. Verify a selected Doc updates in Google and the panel matches on reread. Confirm an unselected file, another member and a read-only connection cannot write. Test a concurrent edit between proposal and approval, revocation mid-run, a dropped write response, reconnect and a paragraph containing emoji. Verify no duplicate writes, room document versions, changed sharing settings or disclosure to the second member.
