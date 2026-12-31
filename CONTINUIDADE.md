# Continuidade — zap-entregas-backend

Atualização: 2026-12-31. `nave-whatsapp-mvp` recebeu a campanha do motorista e o login da Central por código de e-mail. `main` está sendo sincronizada.

## Estado
A página `/campanha/motoristas` destaca a inscrição e a taxa zero, com as regras em `/campanha/motoristas/condicoes`. Os avisos de lançamento usam `NAVE_PUBLIC_LAUNCH_DATE` e o padrão passou a 10/01/2027. A Central entra com código de e-mail; a matrícula TOTP ficou desligada.

## Publicação
O serviço da NAVE publica a partir de `nave-whatsapp-mvp`. A migração `nave/migrations/20261231220000_central_email_otp.sql` foi aplicada na base NAVE. Render não teve variável alterada.

## Testes
`node --test nave/*.test.js`: 88 testes passaram. A página do motorista foi conferida em viewport móvel.

## Próxima ação
Concluir a sincronização de `main` e conferir no ar o envio do código da Central.
