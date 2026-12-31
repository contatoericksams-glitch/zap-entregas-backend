# Continuidade — zap-entregas-backend

Atualização: 2026-12-31. Branch `cursor/nave-campanha-motoristas-b281`.

## Estado
A página `/campanha/motoristas` destaca a inscrição e a taxa zero, com as regras em `/campanha/motoristas/condicoes`. Os avisos de lançamento usam `NAVE_PUBLIC_LAUNCH_DATE` e o padrão passou a 10/01/2027. A Central entra com código de e-mail; a matrícula TOTP ficou desligada.

## Publicação
Ainda não mesclado. Render não teve variável alterada. A migração `nave/migrations/20261231220000_central_email_otp.sql` precisa estar na base NAVE antes do login novo.

## Testes
`node --test nave/*.test.js`: 88 testes passaram. A página do motorista foi conferida em viewport móvel.

## Próxima ação
Mesclar em `nave-whatsapp-mvp` e `main`, aplicar a migração e conferir se o código da Central chega por e-mail.
