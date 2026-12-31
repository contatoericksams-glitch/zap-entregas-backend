# Lançamento NAVE

As corridas e os pagamentos continuam desligados até o Eric ligar as flags. Este arquivo lista o que aplicar e configurar. Nada daqui foi aplicado em produção por este trabalho.

## Páginas de campanha

- Motoristas: `/campanha/motoristas`
- Passageiros: `/campanha/passageiros`

## Migrações, na ordem

Aplicar somente as que ainda não estiverem no banco, nesta ordem:

1. `20261221171000_address_lookup.sql`
2. `20261222104500_commercial_driver_acceptance.sql`
3. `20261222105000_commercial_dispatch.sql`
4. `20261222111400_trip_gps.sql`
5. `20261222114600_guard_driver_document_submission.sql`
6. `20261222120900_driver_device_pin.sql`
7. `20261223121000_ride_receipts.sql`
8. `20261223125200_mercado_pago.sql`
9. `20261223125500_mp_payment_profiles.sql`
10. `20261223131600_prepaid_required.sql`
11. `20261223174500_receipt_delivery_integrity.sql`
12. `20261223174800_central_administrativa.sql`
13. `20261223175500_driver_card_ratings.sql`
14. `20261223180500_driver_onboarding.sql`
15. `20261223183000_google_place_identifiers_review.sql`
16. `20261223211500_driver_email_first.sql`
17. `20261223220000_central_temporary_invite.sql`
18. `20261223223000_driver_self_pin.sql`
19. `20261224100000_natural_dialogue_budget.sql`
20. `20261224130000_passenger_google_budget.sql`
21. `20261224150000_passenger_web_accounts_quotes.sql`
22. `20261224160000_web_dispatch_transaction_review.sql`
23. `20261224170000_web_identification_checkout_review.sql`
24. `20261224180000_web_recovery_cancel_receipt_review.sql`
25. `20261225170000_driver_cpf_resume.sql`
26. `20261225182000_passenger_private_registration.sql`
27. `20261225183000_passenger_incident_access.sql`
28. `20261225184200_passenger_profile_enrollment_ready.sql`
29. `20261230120000_whatsapp_google_commercial_dispatch.sql`
30. `20261231200000_zero_fee_daily_slots.sql`
31. `20261231210000_passenger_live_tracking.sql`

A liberação comercial no banco (`nave_web_dispatch_release` e `nave_passenger_profile_release`) permanece falsa até decisão do Eric.

A migração 30 cria o programa de taxa zero: ligado por padrão, 20 vagas por dia e meta de 6 horas. Não há variável nova no Render. A Central pode desligar o programa e mudar vagas e horas. A taxa de cada corrida fica gravada no aceite. O tempo online conta com sinal do app; a sessão termina após 2 minutos sem sinal.

A migração 31 guarda a posição ao vivo do motorista só durante a corrida ativa. Sem ela, o mapa do passageiro não recebe a posição.

Mapa: sem `NAVE_GOOGLE_MAPS_JS_KEY`, o app usa OpenStreetMap. Para usar o mapa do Google, é preciso ativar a Maps JavaScript API no Google Cloud e criar uma chave de navegador restrita ao site. As chaves atuais de Places e Routes continuam só no servidor. O tempo de chegada usa a Routes API quando `NAVE_GOOGLE_ROUTES_LOOKUP=true`; senão, usa uma estimativa. Mensagem e ligação abrem o WhatsApp da NAVE somente se `NAVE_PUBLIC_WHATSAPP_E164` estiver definido. O número pessoal do motorista não é enviado ao passageiro.

## Variáveis

Já usadas pelo serviço:

- `PORT`
- `WA_VERIFY_TOKEN`
- `META_APP_SECRET`
- `META_PHONE_NUMBER_ID`
- `META_ACCESS_TOKEN`
- `META_GRAPH_VERSION`
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `SUPABASE_PUBLISHABLE_KEY`
- `NAVE_SUPABASE_AUTH_HOST`
- `NAVE_LIVE_QUOTE`
- `NAVE_PRIVATE_OSRM_URL`
- `NAVE_ROUTING_TOKEN`
- `NAVE_GOOGLE_PLACES_API_KEY`
- `NAVE_GOOGLE_LIVE_LOOKUP`
- `NAVE_GOOGLE_ROUTES_LOOKUP`
- `NAVE_GOOGLE_ROUTES_API_KEY`
- `NAVE_PASSENGER_PWA`
- `NAVE_PASSENGER_ACCOUNT`
- `NAVE_PASSENGER_SESSION_SECRET`
- `NAVE_PASSENGER_ORIGIN`
- `NAVE_PASSENGER_GOOGLE_DAILY_CAP`
- `NAVE_PASSENGER_PROFILE_REQUIRED`
- `NAVE_PASSENGER_PROFILE_KEY`
- `NAVE_DRIVER_ONBOARDING`
- `NAVE_DRIVER_ONBOARDING_WA_ID`
- `NAVE_DRIVER_ONBOARDING_EMAIL_OTP`
- `NAVE_DRIVER_PIN`
- `NAVE_PIN_PEPPER`
- `NAVE_CENTRAL_ENABLED`
- `MERCADO_PAGO_ACCESS_TOKEN`
- `MERCADO_PAGO_WEBHOOK_SECRET`
- `MERCADO_PAGO_EXPECTED_APP_ID`
- `MERCADO_PAGO_EXPECTED_SELLER_ID`
- `NAVE_MP_EMAIL_KEY`
- `NAVE_RIDE_RECEIPTS`
- `NAVE_COMMERCIAL_TRIP_GPS`

Campanha, opcionais:

- `NAVE_GOOGLE_ADS_ID` no formato `AW-` seguido de números
- `NAVE_META_PIXEL_ID` só com números
- `NAVE_PUBLIC_WHATSAPP_E164` só com dígitos, com 55 e DDD
- `NAVE_PUBLIC_LAUNCH_DATE` no formato `AAAA-MM-DD`. Se não for definida, vale `2027-01-07`. O aviso de lançamento some no dia seguinte a essa data, no horário de Brasília.

Deixar desligadas até o Eric ligar:

- `NAVE_COMMERCIAL_DISPATCH`
- `NAVE_COMMERCIAL_DRIVER_ACCEPTANCE`
- `NAVE_MP_PAYMENTS`
- `NAVE_MP_ALLOW_CARD`
- `NAVE_PASSENGER_WEB_COMMERCIAL`
