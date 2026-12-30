# Offline tests (never production)
From the repository's nave/ directory:
```sh
node tests/passenger-web-review/local-account-check.cjs
node tests/passenger-web-review/local-check.cjs
node tests/passenger-web-review/local-web-payment-check.cjs
node tests/passenger-web-review/local-recovery-check.cjs
node tests/passenger-web-review/local-recovery-ui-check.cjs
(cd tests/passenger-web-review && npm install --ignore-scripts --no-audit --no-fund)
node tests/passenger-web-review/pglite-review-check.cjs
```
Synthetic fixture addresses, accounts, vehicles, provider orders and payment references only. No environment credentials, external API calls, email delivery, storage download, production database connections or charges. Local HTTP adapter exercises API handlers; UI runs actual app.js with DOM fixture, not physical device. PGlite uses a minimal schema reflecting checked public constraints and the relevant existing SQL functions copied for fidelity; legacy receipt is a deliberately inert stub and the web receipt uses real migration. It is not a migration dry run against a complete production schema. Review full migration/rollback and device flow before commercial release.
