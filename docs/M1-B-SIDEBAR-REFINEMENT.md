# M1-B accepted checkpoint and sidebar refinement

November 29, 2026. Alex accepted M1-B's scoped qualification. Its source, tests, pinned manifests/lockfiles, exact assets, native helper source and applicable documentation were reviewed and committed as `ef82e312e90cea467ec07fbe3b1c65ac8e6dd963`, then pushed to the existing public `TheMiiSquadron/Aether` `origin/main`. The remote hash matched and the working tree was clean immediately after that push.

The staged review covered all 43 files and found no private keys/credential-shaped values, private data, binary artifacts or excluded runtime/store/cache/evidence paths. The one whitespace notice is an intentional Markdown hard line break retained from an upstream README in license notices. Original qualification/failure evidence remains local and ignored.

## Authorized navigation changes

- Sidebar branding now uses the exact red Alex/Omega SVG beside Aether, with a keyboard-operable collapse/expand control.
- Primary navigation is New chat, Conversations, Projects, orange Workshop with the exact hammer SVG, Journals, Knowledge, Tasks. These future capabilities remain disabled; New chat is visibly unavailable until conversations are authorized and implemented.
- Pantheon entries are compact single-line names and exact symbols/colors, with role descriptions retained in accessible names/tooltips and Selene's conversation header. Unavailable assistants retain full identity colors and explicit availability labels. The Pantheon can be collapsed independently.
- Recents has an empty, scrollable region for future persistent M1-C conversations. No synthetic conversations are supplied. Search remains disabled with an explicit unavailable name/tooltip.
- Settings and the Founder group are anchored at the bottom. Alex, The Founder and the red Omega appear there; the redundant upper-right identity is removed.
- The existing right activity panel remains independently collapsible. Sidebar/Pantheon collapse state is local to the current window; existing persistent appearance/right-panel settings are unchanged. Persistence of additional navigation preferences can be considered in the later appearance pass.

No new dependencies, backend operations, model behavior, personal-data imports or M1-C functionality were added. Core/session/audit/Authority code and operational limits are unchanged. The proposed limits policy is a separate [review document](M1-OPERATIONAL-LIMITS-REVIEW.md), not an adopted implementation change.

## Targeted qualification

Strict Home TypeScript compilation and the esbuild/Forge build passed. Five sidebar check groups passed: exact navigation order/unavailable controls; exact identity assets/compact entries/bottom anchoring; independent collapse controls and keyboard operation; small-window layout/settings access; expanded and collapsed automated WCAG 2 A/AA and 2.1 AA checks. Both accessibility states have zero reported violations. The selected assistant hover background was darkened to preserve the fixed violet identity color's contrast; the Founder label uses an appropriate group role. Failed initial accessibility outputs are retained.

All nine existing Home qualification groups passed again, including actual secure connection, 200 control acknowledgements, settings, renewal, renderer isolation and Home restart with the same independent Core. The accepted 180-test M0 suite and unchanged backend/native evidence are reused; no backend source changed, so that full suite was not repeated for this navigation-only delta.

Screenshots, raw accessibility results and check outputs are retained in `.evidence/m1-b-followup/sidebar-*`; the latest pointer is `.evidence/m1-b-followup/latest-sidebar.json`. The accepted pre-refinement build metadata is preserved separately under `.evidence/m1-b-followup/accepted-home-build-*.json`.

The accepted M1-B checkpoint precedes this refinement. Alex subsequently authorized committing and pushing the sidebar refinement, its tests and supporting documentation. The operational-limits document remains a proposal; no material limits change is adopted. **M1-C remains held.**
