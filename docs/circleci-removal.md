# Disconnect CircleCI for the shared VPS projects

Scope: `g18Atc/fet-server`, `g18Atc/fet-frontend`, and `g18Atc/de_solver`.
The backend/frontend `.circleci/config.yml` files are removed in the current
PRs. ODE already has no CircleCI configuration. Woodpecker remains the VPS
deployment system, with separate SSH secrets and its existing repository hooks.

## Account-side disconnection

Removing a configuration file does not disconnect an external CircleCI project.
Complete these steps for each listed project, including an old
`ronaldgosso/fet-server` CircleCI entry if the transferred repository remains
listed there:

1. Open CircleCI, choose the organization and project, then **Project Settings →
   Overview → Stop Building**. For OAuth-style projects, this removes followers,
   cancels running workflows, and removes the VCS integration.
2. For GitHub App projects where Stop Building is unavailable, remove the
   project's pipeline triggers in CircleCI and remove these repositories from
   the CircleCI App's selected repository access under the organization's
   [GitHub App installations](https://github.com/organizations/g18Atc/settings/installations).
   Preserve access for unrelated projects. Do not uninstall Woodpecker or
   SonarCloud integrations.
3. Remove obsolete CircleCI project environment variables, SSH keys, and project
   tokens after disconnecting. Do not revoke a shared SSH key on the VPS if
   Woodpecker still uses it. Do not remove the GitHub checkout keys merely
   because their names mention the VPS.
4. Remove only `ci/circleci:*` requirements from branch protection/rulesets if
   present, retaining other required checks. Both FET repositories publish
   `ci/woodpecker/pr/woodpecker` for PR verification. ODE's Woodpecker workflow
   runs only on main pushes, so do not require a nonexistent ODE PR check.

The organization-admin inspection identified CircleCI App installation
`192397789`, currently set to **All repositories**. Open its
[installation settings](https://github.com/organizations/g18Atc/settings/installations/192397789),
switch **Repository access** to **Only select repositories**, and exclude
`fet-server`, `fet-frontend`, and `de_solver`. Preserve access to
`demo-repository` if it should continue using CircleCI. GitHub's targeted
repository-removal API requires selected-repository mode and cannot remove a
repository while the installation is set to All repositories.

No CircleCI token or connector was available. The only repository webhooks
found for these projects were Woodpecker hooks; no deploy key was clearly
identified as CircleCI-owned. Account-side removal therefore needs an
authenticated CircleCI/GitHub App admin to change the all-repository selection
and stop the CircleCI projects.

## Verification and remaining checks

After merging the removal commits and disconnecting the account integration,
push a small reviewed PR change and confirm that no new `ci/circleci:*` status
appears. Existing check history is retained on old commits. Both FET PRs should
run Woodpecker; main releases deploy to the VPS. ODE keeps its existing main
verification/deployment workflow.

The frontend Woodpecker workflow retains lint, typecheck, core tests, unit
coverage, OpenAPI/generated-artifact checks, Vite build, and bundle budget.
Coverage uses at most two Vitest workers to limit load on the shared VPS.
Cross-browser E2E can be run explicitly with installed Playwright browsers:

```bash
npx playwright install chromium firefox
npx playwright test --project=chromium --project=firefox
```

The backend Docker smoke test remains `bash deploy/integration.sh` on a
disposable host with `CI=true`, including the optional GitHub integration
workflow. Never run it on this VPS: cleanup targets Compose project `fet` and
deletes its volumes. It receives no production secrets on a disposable runner.

Reference: [CircleCI Stop Building documentation](https://circleci.com/docs/guides/security/stop-building-a-project-on-circleci/).
