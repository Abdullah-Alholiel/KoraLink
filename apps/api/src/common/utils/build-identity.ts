// t_21195f09 (owner P1 observability, 2026-12-16): single home for the build
// commit resolver. Moved verbatim from health.controller.ts (it stays
// re-exported there for import-path compatibility) so main.ts can stamp the
// Sentry release with the SAME identity the /health route serves — one commit,
// one truth, no second resolver drifting.
// D-20261121-01 (run #221): build identity must survive the Coolify cutover.
// Render injects RENDER_GIT_COMMIT, Coolify/Docker builds carry GIT_SHA (the
// Dockerfile ARG), other PaaS images use SOURCE_COMMIT. First set wins; an
// empty string never satisfies (empty = absent for identity purposes) so a
// half-configured platform falls through to the next variable instead of
// shipping an empty commit stamp that release-verify would treat as truth.
export function resolveBuildCommit(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  for (const key of ['RENDER_GIT_COMMIT', 'SOURCE_COMMIT', 'GIT_SHA'] as const) {
    const v = env[key];
    if (v) return v;
  }
  return undefined;
}
