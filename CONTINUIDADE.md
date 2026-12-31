# Continuidade — zap-entregas-backend

Atualização: 2026-12-31. `nave-whatsapp-mvp` e `main` receberam a exceção documental temporária do administrador master.

## Estado
Na revisão documental da Central, o administrador master pode liberar motorista e veículo por exceção, com motivo e prazo. A validade é conferida no despacho e na entrada online. A exceção pode ser revogada. O app do motorista pede os documentos pendentes até a data.

## Publicação
O deploy de `nave-whatsapp-mvp` está no ar. A migração `nave/migrations/20261231230000_document_exception.sql` foi aplicada na base NAVE. O único administrador atual ficou marcado como master. Render não teve variável alterada.

## Testes
`node --test nave/*.test.js`: 91 testes passaram. No ar, a Central e o app do motorista já servem os textos da exceção. A rota de exceção recusa acesso sem sessão.

## Próxima ação
Eric entra na Central, abre um cadastro com documentos pendentes e usa “Aprovar como administrador master” se quiser liberar por exceção.
