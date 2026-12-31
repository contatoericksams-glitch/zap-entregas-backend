# Continuidade — zap-entregas-backend

Atualização: 2026-12-31. Branch `cursor/nave-aviso-lancamento-b281`.

## Estado
As páginas de motorista e passageiro avisam o lançamento de 07/01/2027. A data vem de `NAVE_PUBLIC_LAUNCH_DATE` e o aviso some depois desse dia. A oferta de taxa zero continua na página do motorista.

## Testes
Testes locais da data padrão, da data configurada e do desaparecimento do aviso. Render e banco não foram alterados.

## Próxima ação
Mesclar em `nave-whatsapp-mvp` e `main`. A variável é opcional porque o padrão já é 07/01/2027.
