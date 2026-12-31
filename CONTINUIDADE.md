# Continuidade — zap-entregas-backend

Atualização: 2026-12-31. Branch `cursor/nave-passageiro-identidade-b281`.

## Estado
No app `/passageiro/`, o formulário Identifique-se some depois que o e-mail é confirmado. Fica só o e-mail e o link Sair. O cadastro de segurança some depois de salvo e a tela segue para Solicitar corrida.

## Testes
Checagem local no navegador: identificação antes do código, formulário oculto depois da confirmação, sessão mantida ao recarregar e formulário de volta ao sair. Cadastro concluído não deixa o bloco de identificação. Render e banco não foram alterados.

## Próxima ação
Mesclar em `nave-whatsapp-mvp` e `main` e conferir o deploy.
