# NEXTAPP V1.1 · Conexão direta

## Como testar
1. Abra `/v11/` em Chrome ou Edge. Não confunda a nova rota com a landing antiga.
2. Em homologação com cadastro de teste aberto, crie uma conta em cada aparelho só com nome e senha; guarde os NEXT IDs gerados. Não há convite, e-mail ou recuperação de senha para essas contas temporárias. No modo oficial, use conta já verificada ou confirme o e-mail para criar a conta.
3. Adicione o NEXT ID do outro aparelho nos dois sentidos. Envie texto, grave um áudio, envie e reproduza no outro.
4. Escolha **Direto** ou **Reservado** no **Perfil** e deixe o NEXTAPP aberto no destinatário. Segure **PTT** no remetente. Não há pré-ativação manual: se o navegador bloquear o som, o destinatário vê a chamada e toca **Ouvir chamada**. Em Direto com som liberado, os quatro bipes e a recepção são automáticos. Fale quando aparecer **Transmitindo**; ao soltar, termina.
5. Em Frequências, crie um canal público ou privado, convide usuários pelo NEXT ID se for privado e sintonize em cada dispositivo. Só um participante transmite por vez. Saída e silencioso não simulam ouvintes. O contador conta NEXT IDs distintos, não janelas.
6. Em Arquivos Rápidos, envie um arquivo de até 2 MB. O destinatário baixa com sua sessão. Escolha 1, 24 ou 72 horas. Em Perfil, publique um status de texto de 12 horas; ele aparece aos contatos em ambas as listas quando o relacionamento é recíproco.
7. Use **Instalar** ou o menu do navegador. No iPhone, a rota web pode ser adicionada pela opção do Safari; não equivale a um app iOS nativo.

## Rodar
Servidor: Node.js 22.13+ e PostgreSQL. Em `nextapp/direct-backend`, execute `npm ci` e `npm start`. Configure no ambiente protegido:
- `DATABASE_URL`: banco PostgreSQL do ambiente escolhido, com permissão para criar tabelas e índices. Use um banco descartável para testes locais. O SQLite continua atendendo o rádio anterior, mas não habilita cadastro na V1.1.
- `NEXTAPP_MAIL_API_KEY` e `NEXTAPP_MAIL_FROM`: provedor Resend com remetente autorizado. Não versionar. São necessárias para enviar confirmação e recuperação.
- `NEXTAPP_V11_OPEN_TEST=1` somente no ambiente de teste: cria contas isoladas sem e-mail/convite. Desative na versão oficial; contas de teste e suas sessões não são aceitas no modo oficial.
- `NEXTAPP_V11_PILOT_CODE` opcional: convite para novos cadastros no piloto. Não versionar. Se omitido, cadastro não exige convite.
- `NEXTAPP_TRUST_PROXY=1` apenas atrás de proxy conhecido que preencha `X-Forwarded-For`. `NEXTAPP_V11_INSECURE_LOCAL=1` apenas para HTTP de desenvolvimento no próprio dispositivo. Para homologação e celulares, use HTTPS/WSS no host que serve a aplicação.

O PWA e o WebSocket novos têm a mesma origem do servidor. As mensagens e os arquivos são autenticados, com HTTPS/WSS em homologação; **não** há alegação de criptografia ponta a ponta. E-mail não fica visível aos contatos. Sessões do PWA não são compartilhadas com o cliente V1.0; contas já confirmadas reaproveitam o NEXT ID. O áudio de referência enviado não é distribuído; os quatro bipes são gerados no navegador.

## Testes reproduzíveis
- `node --test radio.test.js`: regressão do rádio legado e de IDs.
- `NEXTAPP_TEST_DATABASE_URL=<banco-descartável> node --test evolution.test.js`: PostgreSQL e WebSocket, três contas, duas sessões para uma conta, confirmação e recuperação testadas com caixa de entrada de teste injetada no processo; nenhum e-mail externo é enviado pelo teste automatizado.
- Adicione `NEXTAPP_BROWSER_TEST_MODULE=<caminho-playwright-core>` e `NEXTAPP_CHROMIUM=<executável>` para executar também os fluxos na interface em duas janelas e os checks PWA. O script usa microfone de teste do navegador, não hardware físico.
 
## Limites desta entrega
- Rádio e alertas de novas mensagens na web dependem de aplicativo aberto/conectado. Na V1.1 web, Volume−, tela bloqueada, F8 global, notificações push fora do app e novo app nativo não foram entregues. F8 está limitado à janela em foco. A entrega preserva o Android anterior sem modificá-lo.
- Perfil: status de texto. Arquivos: 10 MB ativos por conta, 2 MB por arquivo, sem download automático. Arquivos expirados ficam imediatamente inacessíveis e são removidos no ciclo de limpeza enquanto o servidor estiver ativo. Cópias já baixadas não são removidas. Áudio gravado de até 45 s e 500 KB, com quota de conta. Frequências: até 24 conexões por canal em um processo; não é teste de carga.
- Não publicar comercialmente sem testes de e-mail real, instalação e validação com dois aparelhos; revisar política de retenção e moderação antes de abrir o cadastro.
