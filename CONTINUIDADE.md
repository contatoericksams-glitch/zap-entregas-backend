# Continuidade — zap-entregas-backend

Atualização: 2026-12-31. `nave-whatsapp-mvp` e `main` receberam a correção do formulário de cadastro do passageiro.

## Estado
O cadastro do passageiro mostra cada rótulo acima do campo, com CPF mascarado e selfie por botão. A exceção documental master e o login da Central por e-mail continuam no ar.

## Publicação
O deploy de `nave-whatsapp-mvp` está no ar. Render não teve variável alterada. O cache do app do passageiro passou a `nave-passenger-shell-v10`.

## Testes
`node --test nave/*.test.js`: 92 testes passaram. O formulário foi conferido em 360 px. No ar, a página e o CSS novos já são servidos.

## Próxima ação
No celular, abrir `/passageiro/`, confirmar o e-mail e conferir o cadastro antes de pedir a corrida.
