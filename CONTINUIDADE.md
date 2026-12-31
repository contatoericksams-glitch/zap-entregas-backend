# Continuidade — zap-entregas-backend

Atualização: 2026-12-31. `nave-whatsapp-mvp` (`118dfff`) e `main` (`443e5aa`) receberam o logo oficial da NAVE.

## Estado
O logo oficial está no ar em SVG branco, SVG escuro e ícone quadrado. Campanhas, passageiro, motorista, inscrição, Central e privacidade usam o mesmo arquivo. O HTML do e-mail OTP com o logo está em `nave/email/otp.html`. O modelo ao vivo do Supabase/Brevo ainda é o texto anterior, porque o painel de autenticação não pôde ser alterado daqui.

## Publicação
O deploy de `nave-whatsapp-mvp` está no ar. Render não teve variável alterada. O cache do app do passageiro passou a `nave-passenger-shell-v11`.
SVG ao vivo: https://nave-whatsapp-backend.onrender.com/static/brand/nave-logo-white.svg

## Testes
`node --test nave/*.test.js`: 94 testes passaram. Campanhas, passageiro, motorista, inscrição e Central foram conferidos em 360 px no ar. O PNG do e-mail abre em https://nave-whatsapp-backend.onrender.com/static/brand/nave-logo-white.png

## Próxima ação
No painel do Supabase, colar `nave/email/otp.html` nos modelos Magic Link/OTP e Confirm signup, mantendo `{{ .Token }}`.
