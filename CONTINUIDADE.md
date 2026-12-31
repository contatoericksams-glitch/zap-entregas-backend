# Continuidade — zap-entregas-backend

<<<<<<< HEAD
Atualização: 2026-12-31. `nave-whatsapp-mvp` recebeu o acompanhamento do passageiro. `main` está sendo sincronizada.
=======
Atualização: 2026-12-31. Branch `cursor/nave-aviso-lancamento-b281`.
>>>>>>> origin/nave-whatsapp-mvp

## Estado
As páginas de motorista e passageiro avisam o lançamento de 07/01/2027. A data vem de `NAVE_PUBLIC_LAUNCH_DATE` e o aviso some depois desse dia. A oferta de taxa zero continua na página do motorista.

## Publicação
O serviço da NAVE publica a partir de `nave-whatsapp-mvp`. Render e banco não foram alterados.

## Testes
<<<<<<< HEAD
Testes locais de distância, estimativa, progresso, avaliação, contato e faixa de status. A folha de acompanhamento foi aberta no navegador em tela de celular.

## Próxima ação
Aplicar `20261231210000_passenger_live_tracking.sql`. Para o mapa do Google, ativar Maps JavaScript API e definir `NAVE_GOOGLE_MAPS_JS_KEY`.
=======
Testes locais da data padrão, da data configurada e do desaparecimento do aviso. Render e banco não foram alterados.

## Próxima ação
Mesclar em `nave-whatsapp-mvp` e `main`. A variável é opcional porque o padrão já é 07/01/2027.
>>>>>>> origin/nave-whatsapp-mvp
