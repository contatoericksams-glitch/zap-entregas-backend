# Continuidade — zap-entregas-backend

Atualização: 2026-12-31. Branch `cursor/nave-motorista-fundador-b281`.

## Estado
Programa de taxa zero por dia: 20 vagas, meta de 6 horas online no dia anterior, rodízio entre motoristas aprovados. Taxa normal 15%. A taxa de cada corrida é gravada no aceite. O programa começa ligado e a Central pode desligar.

## Testes
Regras de elegibilidade, virada do dia em America/Sao_Paulo, rodízio, empates e programa desligado. Render e banco de produção não foram alterados.

## Próxima ação
Mesclar em `nave-whatsapp-mvp` e `main`. Aplicar `20261231200000_zero_fee_daily_slots.sql` antes de usar o painel de taxa.
