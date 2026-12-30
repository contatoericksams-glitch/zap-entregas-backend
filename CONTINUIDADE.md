# Continuidade — zap-entregas-backend

<<<<<<< HEAD
Atualização: 2026-12-30. A `main` passa a conter o código da NAVE usado em `nave-whatsapp-mvp`.

## Estado
O serviço publicado da NAVE continua em `nave-whatsapp-backend`. As flags de corrida e pagamento permanecem desligadas. As páginas de campanha estão em `/campanha/motoristas` e `/campanha/passageiros`.

## Publicação
Código mesclado no repositório. Render e Supabase de produção não foram alterados por este trabalho. Migrações pendentes estão em `nave/LANCAMENTO.md`.

## Próxima ação
Aplicar as migrações ainda ausentes, publicar o serviço da NAVE e só então ligar as flags comerciais.
=======
Atualização: 2026-12-30. Branch `cursor/nave-campanha-passageiro-b281`.

## Estado
A página `/campanha/passageiros` destaca o app do passageiro e deixa o WhatsApp como alternativa. O app publicado abre e cota viagem. Corridas comerciais continuam desligadas.

## Testes
Página de campanha conferida em celular. App publicado: Rodoviária → Shopping Panambi, cotação R$ 5,18, sem botão de pedir corrida.

## Próxima ação
Mesclar em `nave-whatsapp-mvp` e `main`. Não alterar Render nem o banco.
>>>>>>> origin/nave-whatsapp-mvp
