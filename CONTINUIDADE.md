# Continuidade — zap-entregas-backend

Atualização: 2026-12-31. `nave-whatsapp-mvp` recebeu o aviso de lançamento. `main` está sendo sincronizada.

## Estado
As páginas de motorista e passageiro avisam o lançamento de 07/01/2027. A data vem de `NAVE_PUBLIC_LAUNCH_DATE` e o aviso some depois desse dia. A oferta de taxa zero continua na página do motorista.

## Publicação
O serviço da NAVE publica a partir de `nave-whatsapp-mvp`. Render e banco não foram alterados.

## Testes
Testes locais da data padrão, da data configurada e do desaparecimento do aviso. Os textos foram conferidos no navegador.

## Próxima ação
Conferir se o deploy já mostra o aviso de lançamento. A variável é opcional porque o padrão já é 07/01/2027.
