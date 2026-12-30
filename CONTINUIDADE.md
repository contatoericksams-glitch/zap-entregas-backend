# Continuidade — zap-entregas-backend

Atualização: 2026-12-30. Branch `cursor/nave-fluxo-corrida-b281`, baseada em `nave-whatsapp-mvp`.

## Estado conhecido
O serviço publicado da NAVE é `nave-whatsapp-backend`. A cotação pelo app do passageiro funciona. A corrida comercial continua desligada por configuração. A cotação WhatsApp com endereço do Google não virava pedido.

## Alteração desta etapa
Cotação WhatsApp confirmada por Place ID pode seguir para despacho quando pagamento e aceite estiverem prontos. Migração nova, ainda não aplicada: `nave/migrations/20261230120000_whatsapp_google_commercial_dispatch.sql`.

## Testes
Testes locais de unidade, revisão web e PGlite descartável do despacho Google. Sem chamada de cobrança e sem migração em produção.

## Publicação
Não publicado. Não houve merge, alteração no Render nem migração no Supabase.

## Próxima ação
Revisar o pull request. Aplicar a migração só depois da revisão. Ligar despacho e pagamento só quando a operação estiver pronta.
