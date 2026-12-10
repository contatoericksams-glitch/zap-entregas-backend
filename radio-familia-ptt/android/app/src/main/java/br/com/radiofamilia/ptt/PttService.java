package br.com.radiofamilia.ptt;

import android.Manifest;
import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.media.*;
import android.os.*;
import android.util.Log;
import org.json.*;
import okhttp3.*;
import okio.ByteString;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;

public class PttService extends Service {
    public interface Listener {
        void onStatus(String status, boolean connected, boolean talking, String speaker, String[] names);
        default void onChannels(String[] ids, String[] names, String[][] rosters, String selected) {}
        default void onRoom(String channel, String[] roster, boolean[] online, String speaker) {}
        default void onLevel(int level) {}
        default void onPinCreated(String channelName, String pin) {}
        default void onChannelJoined(String channelName) {}
    }
    public class LocalBinder extends Binder { public PttService getService() { return PttService.this; } }
    private final IBinder binder = new LocalBinder();
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Set<Listener> listeners = new CopyOnWriteArraySet<>();
    private final ArrayBlockingQueue<byte[]> audio = new ArrayBlockingQueue<>(36);
    private final AtomicBoolean recording = new AtomicBoolean(false);
    private OkHttpClient http;
    private WebSocket socket;
    private AudioRecord mic;
    private AudioTrack track;
    private Thread recordThread, playThread;
    private volatile boolean playing, connected, talking, held, stopped = true;
    private volatile String status = "Desconectado", speaker;
    private volatile String[] names = new String[0];
    private volatile String selectedChannel = "ch01";
    private volatile String[] channelIds = new String[0], channelNames = new String[0];
    private volatile String[][] channelRosters = new String[0][];
    private volatile String[] roomNames = new String[0];
    private volatile boolean[] roomOnline = new boolean[0];
    private String url, code, userName;
    private int retries = 0;
    private SoundPool cues;
    private final Set<Integer> readyCues = new CopyOnWriteArraySet<>();
    private int cueStart, cueEnd, cueReceive, cueBusy, cueError;
    private long lastErrorCue = -3000;
    private volatile boolean receiveCuePending;
    private volatile long receiveAfter;

    private void initCues() {
        AudioAttributes attrs = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build();
        cues = new SoundPool.Builder().setMaxStreams(2).setAudioAttributes(attrs).build();
        cues.setOnLoadCompleteListener((pool,id,result) -> {
            if(result==0) readyCues.add(id);
        });
        cueStart=cues.load(this,R.raw.ptt_start,1);
        cueEnd=cues.load(this,R.raw.ptt_end,1);
        cueReceive=cues.load(this,R.raw.ptt_receive,1);
        cueBusy=cues.load(this,R.raw.ptt_busy,1);
        cueError=cues.load(this,R.raw.ptt_error,1);
    }
    private synchronized boolean cue(int id) {
        if(cues==null || !readyCues.contains(id)) return false;
        return cues.play(id,0.65f,0.65f,1,0,1f)!=0;
    }
    private synchronized void errorCue() {
        long now=SystemClock.elapsedRealtime();
        if(now-lastErrorCue>=3000) { lastErrorCue=now; cue(cueError); }
    }
    private void setSpeaker(String next) {
        if(next==null) { receiveCuePending=false; }
        else if(!Objects.equals(speaker,next)) {
            receiveCuePending=!next.equalsIgnoreCase(userName==null?"":userName);
        }
        speaker=next;
    }

    private final Runnable heartbeat = new Runnable() {
        @Override public void run() {
            if (!stopped && socket != null) {
                sendControl("ping");
                handler.postDelayed(this, 15000);
            }
        }
    };
    @Override public void onCreate() {
        super.onCreate();
        initCues();
        http = new OkHttpClient.Builder().pingInterval(20, TimeUnit.SECONDS)
                .connectTimeout(15, TimeUnit.SECONDS).readTimeout(0, TimeUnit.SECONDS).build();
        NotificationManager nm = (NotificationManager)getSystemService(NOTIFICATION_SERVICE);
        nm.createNotificationChannel(new NotificationChannel("radio", "Rádio Família", NotificationManager.IMPORTANCE_LOW));
    }
    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        Notification notification = new Notification.Builder(this, "radio")
                .setContentTitle("Rádio Família ativo")
                .setContentText("Canal ligado. Abra o aplicativo para falar.")
                .setSmallIcon(R.drawable.ic_radio).setOngoing(true).build();
        startForeground(77, notification);
        return START_NOT_STICKY;
    }
    @Override public IBinder onBind(Intent intent) { return binder; }
    public void addListener(Listener l) { listeners.add(l); notifyOne(l); }
    public void removeListener(Listener l) { listeners.remove(l); }
    private void notifyOne(Listener l) {
        String s=status, who=speaker;
        boolean c=connected, t=talking;
        String[] n=names;
        String[] ids=channelIds, channelTitles=channelNames, room=roomNames; boolean[] online=roomOnline;
        String[][] channelMembers=channelRosters; String active=selectedChannel;
        handler.post(() -> {
            l.onStatus(s,c,t,who,n);
            if(ids.length>0)l.onChannels(ids,channelTitles,channelMembers,active);
            if(room.length>0)l.onRoom(active,room,online,who);
        });
    }
    private void update(String value) {
        status=value;
        for(Listener l: listeners) notifyOne(l);
    }
    private void emitVoiceLevel(byte[] pcm, int size) {
        long total=0;
        int samples=0;
        for(int i=0;i+1<size;i+=2) {
            int v=(short)((pcm[i]&255)|((pcm[i+1]&255)<<8));
            total+=(long)v*v;
            samples++;
        }
        int level=samples==0?0:(int)Math.min(100, Math.sqrt((double)total/samples)/220);
        for(Listener listener:listeners)handler.post(()->listener.onLevel(level));
    }
    private void sendRequest(JSONObject request) {
        WebSocket ws=socket;
        if(ws!=null && connected)ws.send(request.toString());
    }
    public void createChannel(String title) {
        if(title==null || title.trim().length()<3 || title.trim().length()>48)return;
        try {sendRequest(new JSONObject().put("type","channel_create").put("name",title.trim()));}
        catch(JSONException e){update("Não foi possível criar canal");}
    }
    public void joinChannel(String pin) {
        if(pin==null || !pin.matches("[0-9]{4}"))return;
        try {sendRequest(new JSONObject().put("type","channel_join").put("pin",pin));}
        catch(JSONException e){update("Não foi possível entrar no canal");}
    }
    private void refreshChannels(JSONArray channels) {
        if(channels==null)return;
        channelIds=new String[channels.length()];
        channelNames=new String[channels.length()];
        channelRosters=new String[channels.length()][];
        for(int i=0;i<channels.length();i++){
            JSONObject ch=channels.optJSONObject(i);
            if(ch==null)continue;
            channelIds[i]=ch.optString("id");
            channelNames[i]=ch.optString("name");
            JSONArray users=ch.optJSONArray("users");
            channelRosters[i]=new String[users==null?0:users.length()];
            for(int j=0;j<channelRosters[i].length;j++)channelRosters[i][j]=users.optString(j);
        }
    }
    public void changeChannel(String id) {
        if(!connected || id==null || id.equals(selectedChannel))return;
        held=false; stopRecording(); audio.clear(); receiveAfter=0; receiveCuePending=false;
        WebSocket ws=socket;
        if(ws!=null) {
            try {
                ws.send(new JSONObject().put("type","switch").put("channel",id).toString());
            }catch(Exception e){update("Falha ao mudar canal");}
        }
    }
    public synchronized void connect(String address, String secret, String name) {
        stopped=false;
        url=address; code=secret; userName=name; retries=0;
        open();
    }
    private void open() {
        if(stopped || url == null) return;
        WebSocket old=socket;
        socket=null;
        if(old != null) old.cancel();
        connected=false; talking=false; speaker=null; names=new String[0];
        update("Conectando...");
        try {
            socket=http.newWebSocket(new Request.Builder().url(url).build(), new WebSocketListener() {
                @Override public void onOpen(WebSocket ws, Response response) {
                    try {
                        JSONObject join=new JSONObject();
                        join.put("type","join");
                        join.put("code",code);
                        join.put("name",userName);
                        join.put("channel",selectedChannel);
                        ws.send(join.toString());
                    } catch(JSONException e) { update("Não foi possível entrar"); }
                }
                @Override public void onMessage(WebSocket ws, String json) { handle(json); }
                @Override public void onMessage(WebSocket ws, ByteString data) {
                    if(connected && !talking) {
                        if(receiveCuePending) {
                            receiveCuePending=false;
                            if(cue(cueReceive)) receiveAfter=SystemClock.elapsedRealtime()+172;
                        }
                        byte[] pcm=data.toByteArray();
                        emitVoiceLevel(pcm,pcm.length);
                        if(!audio.offer(pcm)) { audio.poll(); audio.offer(pcm); }
                    }
                }
                @Override public void onClosing(WebSocket ws,int code,String reason) { ws.close(1000,null); }
                @Override public void onClosed(WebSocket ws,int code,String reason) {
                    if(socket != ws) return;
                    boolean fatal = code >= 4001 && code <= 4005;
                    connectionEnded(fatal ? "Acesso recusado: "+reason : "Desconectado", fatal);
                }
                @Override public void onFailure(WebSocket ws, Throwable error, Response response) {
                    if(socket != ws) return;
                    String detail=error==null?"":String.valueOf(error.getMessage());
                    Log.w("RadioFamiliaV2","WebSocket falhou: "+detail);
                    connectionEnded("Sem conexão. Reconectando...",false);
                }
            });
        } catch(Exception e) { connectionEnded("URL inválida",true); }
    }
    private void handle(String text) {
        try {
            JSONObject p=new JSONObject(text);
            switch(p.optString("type")) {
                case "joined":
                    connected=true; retries=0;
                    selectedChannel=p.optString("channel","ch01");
                    refreshChannels(p.optJSONArray("channels"));
                    startPlaying();
                    handler.removeCallbacks(heartbeat);
                    handler.postDelayed(heartbeat,15000);
                    update("Pronto para falar");
                    break;
                case "channels":
                    refreshChannels(p.optJSONArray("channels"));
                    update(status);
                    break;
                case "channel_created":
                    String generatedPin=p.optString("pin","");
                    String createdName=p.optJSONObject("channel")==null?"Novo canal":p.optJSONObject("channel").optString("name","Novo canal");
                    for(Listener listener:listeners)handler.post(()->listener.onPinCreated(createdName,generatedPin));
                    break;
                case "channel_joined":
                    String joinedName=p.optJSONObject("channel")==null?"Canal":p.optJSONObject("channel").optString("name","Canal");
                    for(Listener listener:listeners)handler.post(()->listener.onChannelJoined(joinedName));
                    break;
                case "switched":
                    selectedChannel=p.optString("channel",selectedChannel);
                    speaker=null; roomNames=new String[0];roomOnline=new boolean[0];
                    names=new String[0];audio.clear(); receiveAfter=0; receiveCuePending=false; update("Canal alterado");
                    break;
                case "room_state":
                    if(!selectedChannel.equals(p.optString("channel")))break;
                    JSONArray a=p.optJSONArray("participants");
                    if(a!=null) {
                        String[] all=new String[a.length()];
                        boolean[] online=new boolean[a.length()];
                        java.util.ArrayList<String> connectedNames=new java.util.ArrayList<>();
                        for(int i=0;i<a.length();i++) {
                            JSONObject part=a.optJSONObject(i);
                            all[i]=part==null?"":part.optString("name");
                            online[i]=part!=null&&part.optBoolean("online");
                            if(online[i])connectedNames.add(all[i]);
                        }
                        roomNames=all;roomOnline=online;
                        names=connectedNames.toArray(new String[0]);
                    }
                    setSpeaker(p.isNull("speaker") ? null : p.optString("speaker",null));
                    if(talking && speaker==null) stopRecording();
                    update(talking?"Transmitindo...":speaker==null?"Pronto para falar":speaker+" está falando");
                    break;
                case "error":
                    errorCue();
                    update(p.optString("message","Erro no canal"));
                    break;
                case "granted":
                    if(held) startRecording(); else sendControl("release");
                    break;
                case "speaker":
                    setSpeaker(p.isNull("name")?null:p.optString("name",null));
                    if(speaker==null) {
                        if(talking) stopRecording();
                    }
                    update(talking?"Transmitindo...":speaker==null?"Pronto para falar":speaker+" está falando");
                    break;
                case "busy":
                    held=false;
                    cue(cueBusy);
                    update(p.optString("name","Outra pessoa")+" está falando. Aguarde.");
                    break;
            }
        } catch(JSONException e) { Log.w("RadioFamilia","Pacote JSON inválido"); }
    }
    private void connectionEnded(String message, boolean fatal) {
        if(!stopped && (connected || retries==0)) errorCue();
        connected=false; held=false; stopRecording(); stopPlaying();
        speaker=null; names=new String[0];roomNames=new String[0];roomOnline=new boolean[0];
        handler.removeCallbacks(heartbeat);
        if(fatal) stopped=true;
        update(message);
        if(!stopped) {
            long delay=Math.min(20000,2000L*(1L<<Math.min(retries++,4)));
            handler.postDelayed(() -> { if(!stopped) open(); },delay);
        }
    }
    private void sendControl(String type) {
        WebSocket ws=socket;
        if(ws!=null) ws.send("{\"type\":\""+type+"\"}");
    }
    public void talkDown() {
        if(!connected) { errorCue(); return; }
        if(talking || held) return;
        held=true; sendControl("talk");
    }
    public void talkUp() {
        boolean wasTalking=talking;
        held=false; stopRecording();
        if(connected) sendControl("release");
        if(wasTalking) cue(cueEnd);
    }
    private synchronized void startRecording() {
        if(!connected || !held || recording.get() ||
                checkSelfPermission(Manifest.permission.RECORD_AUDIO)!=PackageManager.PERMISSION_GRANTED) {
            if(held && connected) errorCue();
            sendControl("release"); return;
        }
        try {
            int min=AudioRecord.getMinBufferSize(16000,AudioFormat.CHANNEL_IN_MONO,AudioFormat.ENCODING_PCM_16BIT);
            // Captura normal do microfone: não coloca o áudio no perfil de chamada telefônica.
            mic=new AudioRecord(MediaRecorder.AudioSource.MIC,16000,
                    AudioFormat.CHANNEL_IN_MONO,AudioFormat.ENCODING_PCM_16BIT,Math.max(min,4096));
            if(mic.getState()!=AudioRecord.STATE_INITIALIZED) {
                mic.release(); mic=null; errorCue(); update("Microfone indisponível"); sendControl("release"); return;
            }
            mic.startRecording();
            if(mic.getRecordingState()!=AudioRecord.RECORDSTATE_RECORDING) throw new IllegalStateException("Microfone indisponível");
            recording.set(true); talking=true;
            // Discard microphone frames during the local authorization chirp.
            final long transmitAfter=SystemClock.elapsedRealtime()+(cue(cueStart)?215:0);
            update("Transmitindo...");
            AudioRecord input=mic;
            recordThread=new Thread(() -> {
                byte[] frame=new byte[640];
                while(recording.get()) {
                    int n;
                    try { n=input.read(frame,0,frame.length); }
                    catch(Exception e) { break; }
                    WebSocket ws=socket;
                    if(n>0 && recording.get() && ws!=null && SystemClock.elapsedRealtime()>=transmitAfter) {
                        emitVoiceLevel(frame,n);
                        ws.send(ByteString.of(Arrays.copyOf(frame,n)));
                    }
                }
            },"radio-microfone");
            recordThread.start();
        } catch(Exception e) {
            stopRecording(); errorCue(); update("Erro ao iniciar microfone");
            sendControl("release");
        }
    }
    private synchronized void stopRecording() {
        recording.set(false); talking=false;
        AudioRecord old=mic; mic=null;
        if(old!=null) {
            try { old.stop(); } catch(Exception ignored) {}
            try { old.release(); } catch(Exception ignored) {}
        }
    }
    private synchronized void startPlaying() {
        stopPlaying();
        try {
            int min=AudioTrack.getMinBufferSize(16000,AudioFormat.CHANNEL_OUT_MONO,AudioFormat.ENCODING_PCM_16BIT);
            track=new AudioTrack.Builder()
                .setAudioAttributes(new AudioAttributes.Builder()
                    // Uso MEDIA envia a voz para o alto-falante externo do celular, não para o auricular de chamada.
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                .setAudioFormat(new AudioFormat.Builder().setSampleRate(16000)
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
                .setBufferSizeInBytes(Math.max(min,8192))
                .setTransferMode(AudioTrack.MODE_STREAM).build();
            // Prefere explicitamente o alto-falante principal, mesmo em aparelhos com rota
            // de voz configurada para o auricular. Se o aparelho não aceitar a preferência,
            // USAGE_MEDIA mantém a rota normal de mídia como alternativa.
            AudioManager manager=(AudioManager)getSystemService(AUDIO_SERVICE);
            if(manager!=null) {
                for(AudioDeviceInfo output: manager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
                    if(output.getType()==AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) {
                        if(!track.setPreferredDevice(output))
                            Log.w("RadioFamilia","Sistema não aceitou a rota preferida de alto-falante");
                        break;
                    }
                }
            }
            track.play();
            playing=true;
            AudioTrack output=track;
            playThread=new Thread(() -> {
                while(playing) {
                    try {
                        byte[] frame=audio.poll(200,TimeUnit.MILLISECONDS);
                        if(frame!=null && playing) {
                            long delay=receiveAfter-SystemClock.elapsedRealtime();
                            if(delay>0) Thread.sleep(delay);
                            if(playing) output.write(frame,0,frame.length);
                        }
                    } catch(InterruptedException e) { break; }
                    catch(Exception e) { break; }
                }
            },"radio-recepcao");
            playThread.start();
        } catch(Exception e) { update("Falha no alto-falante"); }
    }
    private synchronized void stopPlaying() {
        playing=false; audio.clear(); receiveAfter=0; receiveCuePending=false;
        if(playThread!=null) playThread.interrupt();
        playThread=null;
        AudioTrack old=track; track=null;
        if(old!=null) {
            try { old.pause(); } catch(Exception ignored) {}
            try { old.flush(); } catch(Exception ignored) {}
            try { old.release(); } catch(Exception ignored) {}
        }
    }
    public synchronized void disconnect() {
        stopped=true; handler.removeCallbacks(heartbeat);
        held=false; stopRecording(); stopPlaying();
        if(socket!=null) { socket.close(1000,"Saindo"); socket=null; }
        connected=false; speaker=null; names=new String[0];roomNames=new String[0];roomOnline=new boolean[0]; update("Desconectado");
    }
    @Override public void onDestroy() {
        disconnect();
        http.dispatcher().executorService().shutdown();
        http.connectionPool().evictAll();
        synchronized(this) {
            if(cues!=null) { cues.release(); cues=null; }
            readyCues.clear();
        }
        super.onDestroy();
    }
}
