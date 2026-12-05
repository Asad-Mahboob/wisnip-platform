# Proposed Wisnip team permissions

| Capability | Creator | Editor | Reviewer | Publisher | Super administrator |
| --- | --- | --- | --- | --- | --- |
| Create and edit own drafts | Yes | Yes | | | Yes |
| Edit team drafts | | Yes | | | Yes |
| Inspect team drafts and saved revisions | Own | Yes | Yes | Yes | Yes |
| Record review decisions | | | Yes | | Yes |
| Publish and unpublish | | | | Yes | Yes |
| Manage team roles and platform settings | | | | | Yes |

Roles are additive. Reviewers and publishers need draft read access for their assigned work. Preserve existing ownership and revision history. Only super administrators can assign team roles, and the interface cannot grant or revoke super administrator access.

Before this change, the application gated every administration route on `super_admin`. Catalogue publication, content management RPCs, storage policies and reusable resource policies also explicitly require that role. A broader route guard alone would either expose unrelated operations or leave delegated users unable to operate under RLS.

## Implemented scope

The hosted schema audit found legacy `creator` and `admin` references, a single-role legacy lookup, and broad authenticated UPDATE grants on production columns. The migration adds independent, additive production roles and database checks for draft saves, ownership and publication fields. Existing super administrators continue to use the legacy role. Grant and revoke delegated roles under **Administration → Team** using the UUID of an existing account.

Reviewers record decisions against immutable saved revisions. Review decisions are advisory. Publishers can pin or unpin a saved Studio revision. Public catalogue snapshots and Edition and settings management still use the existing super-admin workflow. Resource administration and private media rules also retain their existing scope. Delegated users can work with resource-free productions, and previews or saves that need private resources can require a super administrator.

The migration was exercised in a local PostgreSQL fixture based on the hosted table and policy definitions. The hosted schema audit was read-only.
