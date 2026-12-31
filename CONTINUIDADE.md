# Continuidade — zap-entregas-backend

Atualização: 2026-12-31. Branch `cursor/nave-logo-oficial-b281` a partir de `nave-whatsapp-mvp` (`96704b5`).

## Estado
O logo oficial da NAVE foi recriado em SVG e passou a ser o cabeçalho das páginas públicas, dos apps e da Central. Os e-mails de código continuam no modelo atual do Supabase/Brevo; o HTML com o logo está em `nave/email/otp.html` e ainda precisa ser colado no painel de autenticação.

## Publicação
Ainda não mesclado. Render não teve variável alterada. O cache do app do passageiro passa a `nave-passenger-shell-v11` depois do deploy.

## Testes
`node --test nave/*.test.js`: 94 testes passaram. Campanhas, passageiro e privacidade foram conferidos em 360 px no servidor local.

## Próxima ação
Mesclar em `nave-whatsapp-mvp` e `main`, conferir o SVG no ar e atualizar o modelo de e-mail OTP no painel do Supabase.
