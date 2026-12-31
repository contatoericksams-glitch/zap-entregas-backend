# Continuidade — zap-entregas-backend

Atualização: 2026-12-31. Branch `cursor/nave-excecao-documental-b281`.

## Estado
A Central permite ao administrador master liberar motorista e veículo por exceção documental temporária. A validade é conferida no despacho e na entrada online. A campanha do motorista e o login da Central por e-mail continuam no ar.

## Publicação
A migração `nave/migrations/20261231230000_document_exception.sql` foi aplicada na base NAVE. O código ainda precisa ser mesclado em `nave-whatsapp-mvp` e `main`. Render não teve variável alterada.

## Testes
`node --test nave/*.test.js`: 91 testes passaram.

## Próxima ação
Mesclar, conferir o deploy e a tela de revisão da Central.
