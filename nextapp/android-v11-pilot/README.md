# Piloto Android para o rádio do NEXTAPP V1.1

Esta aplicação abre exclusivamente a homologação HTTPS em `/v11/`. Use a conta e o NEXT ID existentes, entrando novamente no piloto Android; o aplicativo não herda cookies do Chrome. Não altera o Android anterior nem precisa de habilitação de acessibilidade ou de leitura de notificações.

Na aba **Rádio**, escolha o contato ou sintonize uma frequência. **Segure Volume +** para abrir a transmissão e solte para encerrar. Na primeira vez, aceite a permissão de microfone e segure novamente. Fora do rádio pronto para transmitir, Volume + ajusta o volume de mídia. Volume − continua sendo controlado pelo Android. O botão de tela segue disponível. Perder o foco, bloquear o aparelho ou mudar de app libera o PTT: este piloto não atende nem transmite com a tela bloqueada.

O atalho reutiliza o mesmo comando F8 do rádio Web e só funciona neste aplicativo Android, nunca no PWA instalado pelo Chrome. Antes de distribuir como piloto, valide em dois aparelhos Android reais: negar/conceder microfone, segurar/soltar, pressionar rapidamente, manter pressionado até transmitir, trocar de app enquanto fala, rádio individual em Direto/Reservado e frequência. Este módulo foca o rádio; não substitui a validação dos downloads e de outros recursos da versão Web.

Build: Android SDK 35, JDK 17 ou 21 e Gradle 8.11.1; execute `gradle :app:assembleDebug`. APK de depuração serve para validação em computador/dispositivo de desenvolvimento (não é versão oficial). A distribuição de confiança deve ser feita por trilha interna do Google Play, assinada pelo responsável pelo aplicativo.
