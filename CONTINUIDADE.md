# Continuidade — zap-entregas-backend

Atualização: 2026-12-31. Pagamento direto ao motorista, diária de R$ 20 e Central “Motoristas ao vivo”.

## Estado
O passageiro pede a corrida com Pix ao motorista ou dinheiro. No fim da viagem vê o valor e, se for Pix, a chave do motorista. O motorista confirma “Recebi o pagamento”. A cobrança da diária começa desligada. Mercado Pago continua desligado.

A Central abre em Motoristas ao vivo: resumo, coluna de corridas, mapa de Toledo e lista com 30 vagas. Cadastros em análise aparecem na lista. O painel lateral reúne revisão documental, exceção master e confirmação da diária.

## Banco
Migrações aplicadas em `mkeexsryqnaxsnshrfqn`: pagamento direto e diária, última posição, teto de 30 vagas e número da corrida. Cobrança da diária: desligada. Valor: 2000 centavos.

## Testes
`node --test nave/*.test.js`: 95 testes passaram. A prévia visual da Central foi conferida em desktop e 390 px.

## Publicação
`nave-whatsapp-mvp` (`d569e02`, PR #81) e `main` (PR #82) receberam a mudança. O deploy `dep-dcrdek5ckfvc73adpfa0` está no ar.
`/central/` abre com a aba Motoristas ao vivo. `/central/assets/live.css` responde 200. O cache do passageiro está em `nave-passenger-shell-v12`.

## Próxima ação
Entrar na Central e conferir a lista real: hoje há 2 cadastros em análise e nenhuma corrida registrada.
