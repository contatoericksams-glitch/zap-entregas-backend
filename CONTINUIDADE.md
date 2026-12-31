# Continuidade — zap-entregas-backend

Atualização: 2026-12-31. `nave-whatsapp-mvp` e `main` receberam a campanha do motorista e o login da Central por código de e-mail.

## Estado
A página `/campanha/motoristas` destaca a inscrição e a taxa zero, com as regras em `/campanha/motoristas/condicoes`. Os avisos de lançamento leem `NAVE_PUBLIC_LAUNCH_DATE=2027-01-10` e mostram 10/01. A Central entra com código de e-mail; a matrícula TOTP ficou desligada.

## Publicação
O deploy de `nave-whatsapp-mvp` está no ar. A migração `nave/migrations/20261231220000_central_email_otp.sql` foi aplicada na base NAVE. Render não teve variável alterada.

## Testes
`node --test nave/*.test.js`: 88 testes passaram. No ar, o código da Central chegou por e-mail, o login abriu a sessão e a saída encerrou o acesso. A auditoria registrou o envio e o login.

## Próxima ação
Eric pode entrar em `/central/` com o e-mail administrativo e o código recebido.
