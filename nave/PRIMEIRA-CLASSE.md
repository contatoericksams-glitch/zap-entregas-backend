# NAVE: 5 Star | Primeira Classe

Candidate for the existing WhatsApp service; no new number or Meta configuration.
Offers an estimate only after the customer has confirmed both pins. The one
approved rate is BRL 3.50 base + BRL 1.65/km + BRL 0.20/min, rounded once.

Before deploying a quote-only release, confirm the database bound to this
service, apply the additive confirms migration in that database, and configure
an authorized private OSRM-compatible HTTPS endpoint (NAVE_PRIVATE_OSRM_URL).
Without a configured router, new quotes are refused. An optional approved
private geocoder can resolve addresses; otherwise the bot requires a pin.
The 35 km quotation ceiling from the earlier patch is a guard, not a
commercial coverage policy. Existing notes about authorized service areas,
retention, and route provider privacy must be resolved before publication.

Separate booking work remains: verified driver onboarding, authenticated driver
PWA and operator dashboard, slot/acceptance safeguards, reliable subscriber
updates, actual service area and route validation, and matching tariff and
category records in the selected booking database.

This version does not dispatch, create paid rides, or charge. It leaves saved
quotes marked non-bookable in the legacy schema. Do not rename older ride or
payment records or activate booking categories to deploy this candidate.

Automated checks: node --test point-confirmation.test.js webhook-confirmation.test.js primeira-classe.test.js
