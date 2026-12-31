# Continuidade — zap-entregas-backend

Atualização: 2026-12-31. `nave-whatsapp-mvp` recebeu o ajuste do app do passageiro. `main` está sendo sincronizada.

## Estado
No app `/passageiro/`, o formulário Identifique-se some depois que o e-mail é confirmado. Fica só o e-mail e o link Sair. O cadastro de segurança some depois de salvo e a tela segue para Solicitar corrida.

## Publicação
O serviço da NAVE publica a partir de `nave-whatsapp-mvp`. Render e banco não foram alterados.

## Testes
Checagem local no navegador: identificação antes do código, formulário oculto depois da confirmação, sessão mantida ao recarregar e formulário de volta ao sair. Cadastro concluído não deixa o bloco de identificação.

## Próxima ação
Conferir se o deploy em `/passageiro/` já mostra o formulário oculto depois do e-mail confirmado.
